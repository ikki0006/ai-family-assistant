import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { request } from "node:http";
import test from "node:test";
import { allowedChange, bridge, validateCandidate, validateQuery } from "./candidate.mjs";
import { DECISION_MODEL, REVIEW_MODEL } from "./gateway.mjs";

test("candidate must be a descendant and must only replace ordinary application sources", () => {
	const id = "FULL-SK17";
	const sha = "b".repeat(40);
	const git = (...args) => {
		if (args[0] === "merge-base")
			return assert.deepEqual(args, ["merge-base", "--is-ancestor", "HEAD", sha]);
		if (args[0] === "diff")
			return "src/bootstrap/test.ts\0docs/test.md\0tests/unit/router.test.ts\0";
		return execFileSync("git", ["ls-tree", "-r", "-z", "HEAD", "src"], { encoding: "utf8" });
	};
	validateCandidate(sha, id, git);
	assert.throws(() => validateCandidate("head", id, git));
	assert.throws(() => validateCandidate(sha, "FULL-SK33", git));
	assert.throws(() =>
		validateCandidate(sha, id, () => {
			throw Error("stale");
		}),
	);
	assert.throws(() =>
		validateCandidate(sha, id, (...args) =>
			args[0] === "ls-tree" ? "120000 blob abc\tsrc/link.ts\0" : git(...args),
		),
	);
	for (const path of [
		"docs/secretary-scenarios.md",
		"package.json",
		"src/x.js",
		"scripts/eval.mjs",
		"tests/evals/rubric.ts",
		".github/workflows/hack.yml",
		"tests/integration/scenario-fixtures.ts",
	])
		assert.equal(allowedChange(path), false);
});
test("candidate can only use the two production text request shapes", () => {
	const decision = {
		model: DECISION_MODEL,
		input: "fixture",
		questions: {
			recipient: { type: "choice", criteria: { assistant: "bot" }, instructions: "test" },
		},
	};
	validateQuery(DECISION_MODEL, decision);
	assert.throws(() => validateQuery(DECISION_MODEL, { ...decision, tools: [] }));
	const generation = {
		systemInstruction: { parts: [{ text: "synthetic" }] },
		contents: [{ role: "user", parts: [{ text: "fixture" }] }],
		tools: [
			{
				functionDeclarations: [{ name: "lookup", description: "check", parametersJsonSchema: {} }],
			},
		],
		generationConfig: {
			maxOutputTokens: 2048,
			thinkingConfig: { thinkingLevel: "low", includeThoughts: false },
		},
	};
	validateQuery(REVIEW_MODEL, generation);
	for (const diff of [
		{ tools: [{ googleSearch: {} }] },
		{ contents: [{ parts: [{ fileData: {} }] }] },
		{ generationConfig: { ...generation.generationConfig, candidateCount: 5 } },
	])
		assert.throws(() => validateQuery(REVIEW_MODEL, { ...generation, ...diff }));
});
test("bridge serializes calls and never relays arbitrary paths or headers", async (t) => {
	const entered = Promise.withResolvers();
	const wait = Promise.withResolvers();
	const seen = [];
	const server = bridge(async (req) => {
		seen.push([req.url, req.headers.get("authorization")]);
		entered.resolve();
		await wait.promise;
		return Response.json({ ok: true });
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	t.after(() => {
		wait.resolve();
		server.close();
	});
	const send = (path, body = "{}") =>
		new Promise((resolve, reject) => {
			const client = request(
				{
					host: "127.0.0.1",
					port: server.address().port,
					method: "POST",
					path,
					headers: { Authorization: "test" },
				},
				(r) => {
					r.resume();
					resolve(r.statusCode);
				},
			);
			client.on("error", reject);
			client.end(body);
		});
	assert.equal(await send("/other"), 400);
	assert.equal(await send("/infer", "x".repeat(65537)), 400);
	const first = send("/infer");
	await entered.promise;
	assert.equal(await send("/infer"), 400);
	wait.resolve();
	assert.equal(await first, 200);
	assert.deepEqual(seen, [["https://eval.invalid/infer", null]]);
});
