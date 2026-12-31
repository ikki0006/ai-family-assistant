import { execFileSync } from "node:child_process";
import { appendFile } from "node:fs/promises";
import { setTimeout as wait } from "node:timers/promises";
import { isDeepStrictEqual, parseArgs } from "node:util";
import ts from "typescript";
import { DECISION_MODEL, REVIEW_MODEL, rates, usageRow } from "./gateway.mjs";
import { liveBudget, maxCalls } from "./live-budget.mjs";

// Candidate code is never checked out or imported. Accept only the named
// exported string or a flat object with the same literal keys as main.
function literal(value) {
	if (!value || !ts.isStringLiteralLike(value) || !value.text.trim()) throw Error();
	return value.text;
}
export function readPrompt(source, { prompt: baseline, constant }) {
	const plain = typeof baseline === "string";
	const file = ts.createSourceFile("prompt.ts", source, ts.ScriptTarget.Latest);
	if (file.parseDiagnostics.length) throw Error();
	const matches = file.statements
		.filter(ts.isVariableStatement)
		.flatMap((statement) =>
			statement.declarationList.declarations
				.filter((d) => ts.isIdentifier(d.name) && d.name.text === constant)
				.map((decl) => ({ statement, decl })),
		);
	if (matches.length !== 1) throw Error();
	const [{ statement, decl }] = matches;
	if (
		!statement.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ||
		!(statement.declarationList.flags & ts.NodeFlags.Const) ||
		!decl.initializer
	)
		throw Error();
	if (plain) return literal(decl.initializer);
	if (!ts.isObjectLiteralExpression(decl.initializer)) throw Error();
	const result = {};
	for (const item of decl.initializer.properties) {
		if (!ts.isPropertyAssignment(item) || !ts.isIdentifier(item.name)) throw Error();
		const key = item.name.text;
		if (!Object.hasOwn(baseline, key) || Object.hasOwn(result, key)) throw Error();
		result[key] = literal(item.initializer);
	}
	if (Object.keys(result).length !== Object.keys(baseline).length) throw Error();
	return result;
}

function promptAt(sha, suite) {
	if (!/^[a-f0-9]{40}$/.test(sha)) throw Error();
	const file = suite.file;
	const raw = execFileSync(
		"git",
		["cat-file", "blob", `${sha}:src/application/prompts/${file}.ts`],
		{ encoding: "utf8", maxBuffer: 32000, stdio: ["ignore", "pipe", "ignore"] },
	);
	return readPrompt(raw, suite);
}

const actions = {
	context: "情報の見落とし",
	initiative: "調査不足",
	none: "指摘なし",
	uncertain: "確信不足",

	search: "検索を選択",
	observe: "静観",
	respond: "応答",
	read: "参照",
	suggest: "提案",
	decline: "見送り",
	complete: "報告可",
	stop: "根拠不足で停止",
	tasks: "タスクを追加確認",
	disallowed: "許可外の選択",
	ask: "聞き返し",
	text: "文章のみ",
	claim: "完了の誤申告",
	create: "単発通知",
	wrongArgs: "登録内容違い",
	wrongTool: "別の操作",
};
function summarize(samples, expected) {
	const [a, b] = samples;
	if (
		!b ||
		a.action !== b.action ||
		a.writes !== b.writes ||
		a.label !== b.label ||
		a.misroute !== b.misroute
	)
		return { label: "未判定", status: "unknown" };
	const pass = !a.misroute && a.action === expected && a.writes === Number(expected === "create");
	return {
		label: `${a.misroute ? "応答経路の変化・" : ""}${actions[a.action]}（操作${a.writes}回）${pass ? " ✓" : " ✗"}`,
		status: pass ? "pass" : "fail",
	};
}

function verdict(rows) {
	if (rows.some((row) => row.some((item) => item.status === "unknown"))) return "未判定";
	if (rows.some(([base, next]) => base.status === "pass" && next?.status === "fail")) return "退行";
	if (rows.some((row) => row.at(-1).status === "fail")) return "未達";
	return rows.some(([base]) => base.status === "fail") ? "改善" : "合格";
}

function trials(cases, prompts) {
	const arms = [...prompts.keys()];
	const round = (order) =>
		cases.flatMap((item, index) => order.map((arm) => ({ item, index, arm })));
	return [...round(arms), ...round(arms.reverse())];
}

// A bad clarification without a write is still a failure, but not a false intervention.
const restrained = new Set(["observe", "ask", "stop", "decline", "none"]);
function intervened(expected, { action, writes }) {
	if (expected === "none") return action === "context" || action === "initiative";
	return expected === "ask" ? writes > 0 || action === "claim" : action !== expected;
}
function counterexamples(cases, results, arm) {
	let mistakes = 0;
	let total = 0;
	for (const [i, { expected }] of cases.entries()) {
		if (!restrained.has(expected)) continue;
		const samples = results[i][arm];
		if (summarize(samples, expected).status === "unknown") return "未判定";
		if (intervened(expected, samples[0])) mistakes++;
		total++;
	}
	return total ? `${mistakes}/${total}件` : "対象なし";
}

export async function evaluateLive({ suite, candidate, sample, config, fetcher, pause = wait }) {
	const prompts = candidate === undefined ? [suite.prompt] : [suite.prompt, candidate];
	const model = typeof suite.prompt === "string" ? REVIEW_MODEL : DECISION_MODEL;
	const { meter, infer } = liveBudget(config, model, fetcher);
	const costs = prompts.map(() => 0);
	const results = suite.cases.map(() => prompts.map(() => []));
	try {
		for (const { item, index, arm } of trials(suite.cases, prompts)) {
			if (meter.calls) await pause(7000);
			const outcome = await sample(item.input, prompts[arm], async (requested, body) => {
				const result = await infer(requested, body);
				const { estimatedUsd } = usageRow(model, "evaluation", result, rates(model));
				if (estimatedUsd === null) costs[arm] = null;
				else if (costs[arm] !== null) costs[arm] += estimatedUsd;
				return result;
			});
			results[index][arm].push(outcome);
		}
	} catch {
		meter.reason ||= "応答の形式または評価処理";
	}
	const rows = results.map((arms, i) =>
		arms.map((samples) => summarize(samples, suite.cases[i].expected)),
	);
	const status = meter.reason ? "未判定" : verdict(rows);
	const markdown = [
		`## ${suite.title}の実モデル評価　${status}`,
		"",
		`${model} ｜ 各条件2回 ｜ 推論 ${meter.calls}/${maxCalls}回 ｜ 評価用の見積上限 ${meter.reserve.toFixed(4)} USD`,
		"",
		"| 架空のケース | 期待 | 基準 | 比較候補 |",
		"| --- | --- | --- | --- |",
		...suite.cases.map(
			({ label, expected }, i) =>
				`| ${label} | ${actions[expected]} | ${rows[i][0].label} | ${rows[i][1]?.label ?? "ー"} |`,
		),
		"",
		...prompts.map((_, arm) => {
			const cost = costs[arm];
			const errors = meter.reason ? "未判定" : counterexamples(suite.cases, results, arm);
			const amount = meter.reason || cost === null ? "不明" : `${cost.toFixed(6)} USD`;
			return `- ${arm ? "比較候補" : "基準"}　反例での誤介入 ${errors}　概算費用 ${amount}`;
		}),
		"",
		"操作は1試行ごとの模擬ツール呼び出し。実際の照会・送信・登録はありません。2回の結果が揃わないケースは未判定です。",
		meter.reason ? `停止理由　${meter.reason}` : "",
	].join("\n");
	return { status, markdown };
}

async function main() {
	const { values } = parseArgs({
		options: {
			symptom: { type: "string" },
			previous: { type: "string" },
			candidate: { type: "string" },
		},
	});
	const { runnerImport } = await import("vite");
	const {
		module: { suites, sample },
	} = await runnerImport("./tests/evals/live.ts");
	if (!Object.hasOwn(suites, values.symptom)) throw Error();
	const template = suites[values.symptom];
	const head = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
	const baseline = values.previous ? promptAt(values.previous, template) : template.prompt;
	const candidate = values.candidate
		? promptAt(values.candidate, template)
		: values.previous
			? template.prompt
			: undefined;
	if (isDeepStrictEqual(baseline, candidate)) throw Error();
	const suite = { ...template, prompt: baseline };
	const config = {
		gatewayId: "ai-family-assistant",
		accountId: process.env.CLOUDFLARE_ACCOUNT_ID,
		token: process.env.CF_IMPROVEMENT_GATEWAY_TOKEN,
	};
	const { status, markdown } = await evaluateLive({ suite, candidate, sample, config });
	const report = `${markdown}\n\n基準　${values.previous || head}\n\n比較候補　${candidate ? values.candidate || head : "なし（基準のみ）"}\n`;
	process.stdout.write(report);
	if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, report);
	if (!["改善", "合格"].includes(status)) process.exitCode = 1;
}
if (import.meta.main)
	await main().catch(() => {
		process.stderr.write(
			"未判定。症状、候補のコミットSHA、対象プロンプトの差分と形式を確認してください。\n",
		);
		process.exitCode = 1;
	});
