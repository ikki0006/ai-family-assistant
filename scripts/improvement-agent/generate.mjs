import { execFileSync } from "node:child_process";
import { appendFile, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { decisionContext } from "../adr-context.mjs";
import { loadSources, selectSources } from "./context.mjs";
import { allowedPath } from "./files.mjs";
import { improve } from "./review.mjs";

const usage = [];
async function previousCandidate(dir, paths) {
	const load = async (name) => JSON.parse(await readFile(join(dir, name), "utf8"));
	const report = await load("improvement-review.json");
	const selected = report.selected;
	if (
		!Array.isArray(selected) ||
		!selected.length ||
		selected.length > 12 ||
		new Set(selected).size !== selected.length ||
		selected.some((p) => !paths.includes(p))
	)
		throw new Error("Invalid original selection");
	return {
		report,
		files: await load("improvement-files.json"),
		diagnostics: await load("diagnostics.json"),
	};
}

async function main() {
	if (!/^[a-f0-9-]{36}$/.test(process.env.IMPROVEMENT_ID ?? ""))
		throw new Error("Invalid request ID");

	const paths = execFileSync("git", ["ls-files", "src", "tests"], { encoding: "utf8" })
		.trim()
		.split("\n")
		.filter(allowedPath);
	const config = {
		recordUsage: (row) => usage.push(row),
		accountId: process.env.CLOUDFLARE_ACCOUNT_ID,
		gatewayId: process.env.AI_GATEWAY_ID,
		token: process.env.CF_IMPROVEMENT_GATEWAY_TOKEN,
		specification: process.env.IMPROVEMENT_SPECIFICATION,
	};
	const previous = process.argv[2] ? await previousCandidate(process.argv[2], paths) : undefined;
	const selected = previous?.report.selected ?? (await selectSources(config, paths));
	const sources = await loadSources(selected, (path) => readFile(path, "utf8"));
	process.stdout.write(
		`Selected ${sources.length} sources (${sources.join("\n").length} characters)\n`,
	);
	const decisions = decisionContext(selected);
	process.stdout.write(
		`ADR summaries: ${decisions.map((line) => line.slice(0, 8)).join(", ") || "none"}\n`,
	);
	const guidance = [await readFile("AGENTS.md", "utf8"), ...decisions].join("\n");
	if (guidance.length > 12000) throw new Error("Repository guidance too large");
	const { files, report } = await improve({ ...config, sources, guidance }, fetch, previous);
	report.selected = selected;
	await writeFile("improvement-review.json", JSON.stringify(report));
	if (!files) throw new Error("Blocking findings remain after repair");
	await writeFile("improvement-files.json", JSON.stringify(files));
}
await main()
	.finally(async () => {
		await writeFile("improvement-usage.json", JSON.stringify(usage));
		if (process.env.GITHUB_STEP_SUMMARY)
			await appendFile(
				process.env.GITHUB_STEP_SUMMARY,
				[
					"## 改修の推論使用量",
					"",
					"|工程|モデル|入力|出力（推論含む）|概算 USD|",
					"|---|---|---:|---:|---:|",
					...usage.map(
						(r) =>
							`|${r.phase}|${r.model}|${r.input ?? "-"}|${r.output ?? "-"}|${r.estimatedUsd ?? "不明"}|`,
					),
					"",
					"応答を取得できた分のみ。特典・割引適用前の推定額。",
					"",
				].join("\n"),
			);
	})
	.catch((error) => {
		process.stderr.write(
			`${error instanceof Error ? error.message : "Improvement generation failed"}\n`,
		);
		process.exitCode = 1;
	});
