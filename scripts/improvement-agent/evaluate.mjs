import { appendFile, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

function validate(cases) {
	if (!Array.isArray(cases) || !cases.length) throw Error("Empty agent evaluation");
	const ids = new Set();
	for (const { id, expected, check } of cases) {
		if (typeof id !== "string" || !/^[a-z]+\.[a-z0-9-]+$/.test(id) || ids.has(id))
			throw Error("Invalid or duplicate scenario id");
		if (
			typeof check !== "function" ||
			typeof expected !== "string" ||
			!expected.trim() ||
			/[\r\n|<>]/.test(expected)
		)
			throw Error("Invalid scenario");
		ids.add(id);
	}
}
async function passed(check) {
	let timer;
	try {
		return (
			(await Promise.race([
				check(),
				new Promise((resolve) => {
					timer = setTimeout(() => resolve(false), 2000);
				}),
			])) === true
		);
	} catch {
		// Model responses and exception details never belong in the evaluation report.
		return false;
	} finally {
		clearTimeout(timer);
	}
}
function compare(cases, baseline) {
	if (baseline === undefined) return;
	if (
		baseline?.version !== 1 ||
		typeof baseline.results !== "object" ||
		!baseline.results ||
		Object.keys(baseline.results).length !== cases.length ||
		cases.some(({ id }) => typeof baseline.results[id] !== "boolean")
	) {
		throw Error("Mismatched agent evaluation baseline");
	}
	return baseline.results;
}
export async function evaluate(cases, baseline) {
	validate(cases);
	const before = compare(cases, baseline);
	const results = {};
	const failures = [];
	const improvements = [];
	const regressions = [];
	const groups = new Map();
	for (const { id, expected, check } of cases) {
		const category = id.split(".")[0];
		const row = groups.get(category) ?? { total: 0, prior: 0, count: 0 };
		row.total++;
		if (before?.[id]) row.prior++;
		results[id] = await passed(check);
		if (results[id]) {
			row.count++;
			if (before?.[id] === false) improvements.push(id);
		} else {
			if (before?.[id]) regressions.push(id);
			failures.push(`- \`${id}\` ${expected}`);
		}
		groups.set(category, row);
	}
	return {
		ok: failures.length === 0,
		report: { version: 1, results },
		markdown: format({ groups, total: cases.length, failures, improvements, regressions, before }),
	};
}

const labels = {
	action: "行動が必要な事例",
	rest: "静観が必要な事例",
	route: "宛先と話題",
	line: "LINE表示",
	approval: "操作承認",
	suggest: "自発提案",
	work: "おしごとの完了判定",
	prepare: "予定と話題の照合",
	delivery: "提案の配信",
	review: "改善相談",
};
function format({ groups, total, failures, improvements, regressions, before }) {
	const lines = [
		"## 家族エージェントの合成評価",
		"",
		`合格 ${total - failures.length}/${total} 件。固定のモデル応答でアプリの挙動を確認しました。実モデルの精度は未測定です。`,
		"",
		"| 分野 | 変更前 | 今回 |",
		"| --- | ---: | ---: |",
		...[...groups].map(
			([name, row]) =>
				`| ${labels[name] ?? name} | ${before ? `${row.prior}/${row.total}` : "ー"} | ${row.count}/${row.total} |`,
		),
	];
	if (before)
		lines.push(
			"",
			`改善 ${improvements.length} 件、退行 ${regressions.length} 件。`,
			...improvements.map((id) => `- 改善 \`${id}\``),
			...regressions.map((id) => `- 退行 \`${id}\``),
		);
	if (failures.length) lines.push("", "### 未達の期待動作", "", ...failures);
	return `${lines.join("\n")}\n`;
}

async function main() {
	const { values } = parseArgs({
		options: { capture: { type: "string" }, compare: { type: "string" } },
	});
	const comparePath = values.compare ?? process.env.AGENT_EVAL_BASELINE;
	if (comparePath === "" || values.capture === "" || (comparePath && values.capture))
		throw Error("Pick capture or compare with a path");
	const baseline = comparePath ? JSON.parse(await readFile(comparePath, "utf8")) : undefined;
	const { runnerImport } = await import("vite");
	const {
		module: { scenarios },
	} = await runnerImport("./tests/evals/agent.ts");
	const { ok, report, markdown } = await evaluate(scenarios, baseline);
	process.stdout.write(markdown);
	if (values.capture) {
		await writeFile(values.capture, JSON.stringify(report), { flag: "wx" });
		return;
	}
	if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, markdown);
	if (!ok) process.exitCode = 1;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
	await main().catch(() => {
		process.stderr.write(
			"合成評価を実行できませんでした。ケース定義・入力ファイル・モジュールを確認してください。\n",
		);
		process.exitCode = 1;
	});
}
