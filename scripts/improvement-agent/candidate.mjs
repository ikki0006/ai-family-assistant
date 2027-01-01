import { execFile, execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { z } from "zod";
import { DECISION_MODEL } from "./gateway.mjs";

const text = z.string();
const question = z.strictObject({
	type: z.enum(["noul", "choice"]),
	instructions: text,
	criteria: z.record(text, text).optional(),
});
const decisions = z.strictObject({
	model: z.literal(DECISION_MODEL),
	input: text,
	questions: z.record(text, question),
});
const object = z.record(text, z.unknown());
const call = { name: text, id: text.optional() };
const part = z.strictObject({
	text: text.optional(),
	thoughtSignature: text.optional(),
	thought: z.boolean().optional(),
	functionCall: z.strictObject({ ...call, args: object.optional() }).optional(),
	functionResponse: z.strictObject({ ...call, response: object }).optional(),
});
const declarations = z.strictObject({
	name: text,
	description: text,
	parametersJsonSchema: object.optional(),
});
const generation = z.strictObject({
	systemInstruction: z.strictObject({ parts: z.array(z.strictObject({ text })) }),
	contents: z.array(
		z.strictObject({ role: z.enum(["user", "model"]).optional(), parts: z.array(part) }),
	),
	tools: z.array(z.strictObject({ functionDeclarations: z.array(declarations) })).optional(),
	generationConfig: z.strictObject({
		maxOutputTokens: z.literal(2048),
		thinkingConfig: z.strictObject({
			thinkingLevel: z.literal("low"),
			includeThoughts: z.literal(false),
		}),
	}),
});

// Candidate inputs cannot enable provider-side search, hosted tools, file access,
// extra candidates or custom token settings. Budget and endpoint stay on main.
export function validateQuery(model, body) {
	(model === DECISION_MODEL ? decisions : generation).parse(body);
}

const image =
	"node:26.15.1-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214";

export function allowedChange(path) {
	// Tests added to the PR are exercised in ordinary CI. Never import them here.
	return (
		/^src\/[\w./-]+\.ts$/.test(path) ||
		/^tests\/(unit|integration)\/[\w./-]+\.test\.ts$/.test(path) ||
		(/^docs\/[\w./-]+\.md$/.test(path) && path !== "docs/secretary-scenarios.md")
	);
}

export function validateCandidate(
	sha,
	id,
	git = (...args) => execFileSync("git", args, { encoding: "utf8" }),
) {
	if (!/^[a-f0-9]{40}$/.test(sha) || !/^(?:FULL-SK(?:0[1-9]|[12]\d|3[0-2])|RC0[1-4])$/.test(id))
		throw Error("Invalid candidate or trial");
	git("merge-base", "--is-ancestor", "HEAD", sha);
	const paths = git("diff", "--no-renames", "--name-only", "-z", "HEAD", sha)
		.split("\0")
		.filter(Boolean);
	if (!paths.some((p) => p.startsWith("src/")) || !paths.every(allowedChange))
		throw Error("Separate application changes from evaluation, dependencies and deployment");
	const files = git("ls-tree", "-r", "-z", sha, "src").split("\0").filter(Boolean);
	if (
		!files.length ||
		files.some((line) => !/^100644 blob [0-9a-f]+\tsrc\/[\w./-]+\.(?:ts|gitkeep)$/.test(line))
	)
		throw Error("Unexpected source type");
}

// Only one request can reach the budget meter at a time, even if the runner
// disconnects while inference is outstanding. Accept no arbitrary proxy URLs.
export function bridge(service) {
	let busy = false;
	return createServer(async (req, res) => {
		if (
			busy ||
			req.method !== "POST" ||
			!["/begin", "/observation", "/scenario", "/infer"].includes(req.url)
		) {
			res.writeHead(400).end();
			return;
		}
		busy = true;
		try {
			let bytes = 0;
			const chunks = [];
			for await (const chunk of req) {
				bytes += chunk.length;
				if (bytes > 65536) throw Error();
				chunks.push(chunk);
			}
			const answer = await service(
				new Request(`https://eval.invalid${req.url}`, {
					method: "POST",
					body: Buffer.concat(chunks),
				}),
			);
			res.writeHead(answer.status).end(Buffer.from(await answer.arrayBuffer()));
		} catch {
			res.writeHead(400).end();
		} finally {
			busy = false;
		}
	});
}

export async function isolatedTrial(id, kind, service) {
	const dir = await mkdtemp(resolve(tmpdir(), "eval-"));
	const server = bridge(service);
	try {
		server.maxConnections = 4;
		server.listen(resolve(dir, "gateway"));
		await once(server, "listening");
		const mount = (src, dst) => ["--mount", `type=bind,src=${resolve(src)},dst=/${dst},readonly`];
		await promisify(execFile)(
			"docker",
			[
				"run",
				"--rm",
				"--pull=never",
				"--network=none",
				"--read-only",
				"--cap-drop=ALL",
				"--security-opt=no-new-privileges",
				"--user",
				`${process.getuid()}:${process.getgid()}`,
				"--pids-limit=512",
				"--memory=5g",
				"--cpus=2",
				"--tmpfs",
				"/tmp:exec,nosuid,size=2g",
				...mount(process.env.CASE_DIR, "case"),
				...mount("node_modules", "deps"),
				...mount(dir, "bridge"),
				...mount("/etc/ssl/certs/ca-certificates.crt", "etc/ssl/certs/ca-certificates.crt"),
				"--env",
				"HOME=/tmp",
				"--env",
				"CI=true",
				"--env",
				"WRANGLER_SEND_METRICS=false",
				image,
				"sh",
				"-ec",
				'cp -a /case /tmp/app && cd /tmp/app && cp -a /deps node_modules && exec node scripts/improvement-agent/run-harness.mjs "$@"',
				"runner",
				id,
				kind,
			],
			{ env: { PATH: process.env.PATH }, timeout: 510000, maxBuffer: 2 ** 20 },
		);
	} finally {
		server.close();
		server.closeAllConnections();
		await rm(dir, { recursive: true, force: true });
	}
}
if (import.meta.main) {
	validateCandidate(process.env.CANDIDATE, process.env.TRIAL);
	execFileSync("docker", ["pull", image], { stdio: "inherit", env: { PATH: process.env.PATH } });
}
