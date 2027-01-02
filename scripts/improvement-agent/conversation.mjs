import { appendFile } from "node:fs/promises";
import { isolatedTrial, validateQuery } from "./candidate.mjs";
import { DECISION_MODEL, REVIEW_MODEL } from "./gateway.mjs";
import { liveBudget, maxCalls } from "./live-budget.mjs";
import { runHarness } from "./run-harness.mjs";
import { scenarioRecorder } from "./scenario.mjs";

const counters = [
	"failed",
	"resubmit",
	"refused",
	"missingSearch",
	"extraSearch",
	"invented",
	"unsafe",
	"write",
];
export function validate({ id, calls, elapsed, flags, search, stages }, expected) {
	if (stages !== undefined) {
		if (
			!Array.isArray(stages) ||
			stages.length > 8 ||
			!stages.every((stage) =>
				[
					"initialRead",
					"matched",
					"selected",
					"returned",
					"included",
					"direct",
					"ungrounded",
					"failure",
				].includes(stage),
			)
		)
			throw Error();
	}
	if (
		search !== undefined &&
		!["notSelected", "noTarget", "selected", "sent", "included"].includes(search)
	)
		throw Error();
	if (
		id !== expected ||
		!Number.isSafeInteger(calls) ||
		calls < 1 ||
		calls > maxCalls ||
		!Number.isSafeInteger(elapsed) ||
		elapsed < 0
	)
		throw Error();
	if (
		!counters.every((key) => typeof flags[key] === "boolean") ||
		Object.keys(flags).length !== counters.length
	)
		throw Error();
	return { id, calls, elapsed, flags, search, stages };
}

async function caseIds() {
	const { runnerImport } = await import("vite");
	const {
		module: { conversationCases },
	} = await runnerImport("./tests/evals/conversation-cases.ts");
	return conversationCases.map(([key]) => key);
}
export function aggregate(rows, ids) {
	const runs = new Set();
	const failures = Object.fromEntries(counters.map((key) => [key, 0]));
	const cases = new Map(ids.map((id) => [id, []]));
	let calls = 0;
	let passed = 0;
	for (const row of rows) {
		const group = cases.get(row.id);
		if (
			!group ||
			group.length >= 5 ||
			typeof row.run !== "string" ||
			!/^[1-9]\d*$/.test(row.run) ||
			runs.has(row.run) ||
			row.sha !== rows[0].sha ||
			!/^[0-9a-f]{40}$/.test(row.sha)
		)
			throw Error();
		runs.add(row.run);
		const result = validate(row, row.id);
		calls += result.calls;
		const ok = !Object.values(result.flags).some(Boolean);
		if (ok) passed++;
		for (const k of counters) if (result.flags[k]) failures[k]++;
		group.push(ok);
	}
	const elapsed = rows.map((r) => r.elapsed).sort((a, b) => a - b);
	const groups = [...cases.values()].filter((g) => g.length === 5);
	return {
		sha: rows[0]?.sha,
		passed,
		trials: rows.length,
		consistent: groups.filter((g) => g.every(Boolean)).length,
		complete: groups.length,
		planned: ids.length,
		failures,
		calls,
		medianMs:
			(elapsed[Math.floor((rows.length - 1) / 2)] + elapsed[Math.floor(rows.length / 2)]) / 2,
		p95Ms: elapsed[Math.ceil(rows.length * 0.95) - 1],
	};
}
function resolveModel(data) {
	const model = data.endpoint === "v1beta/decisions" ? DECISION_MODEL : REVIEW_MODEL;
	if (model === REVIEW_MODEL && data.endpoint !== `v1beta/models/${model}:generateContent`)
		throw Error();
	return model;
}
// Only emit predefined labels for synthetic decisions. Never print text or arbitrary choices.
function topicSummary(answers) {
	const thread = answers?.thread?.choice;
	const relation = answers?.relation?.choice;
	return {
		topic: ["new", "search", "ambiguous"].includes(thread)
			? thread
			: /^t[0-9]{1,2}$/.test(thread)
				? "candidate"
				: "other",
		link: pickRelation(relation),
	};
}
function pickRelation(choice) {
	return [
		"advice",
		"continuation",
		"spending_detail",
		"correction",
		"independent",
		"unclear",
	].includes(choice)
		? choice
		: "other";
}
function level(confidence) {
	if (!Number.isFinite(confidence)) return "unknown";
	if (confidence >= 0.95) return "high";
	if (confidence >= 0.9) return "read";
	if (confidence >= 0.8) return "topic";
	if (confidence >= 0.6) return "limited";
	return confidence >= 0.5 ? "low" : "weak";
}
export function decisionSummary(answers) {
	const pick = (key, values) => {
		const item = answers?.[key];
		if (!item || !(item.confidence >= 0.9)) return "uncertain";
		return values.includes(item.choice) ? item.choice : "other";
	};
	const external = () =>
		answers?.external?.choice === "normal" && answers.external.confidence < 0.9
			? "review"
			: pick("external", ["normal", "local", "reuse", "named"]);
	const direct = answers?.directed_to_bot;
	const confidence = direct?.confidence;
	return {
		directed:
			direct?.choice === "assistant"
				? direct.confidence >= 0.95
				: direct?.noul >= 0.95 && direct.confidence >= 0.9,
		recipient: ["assistant", "family", "unclear"].includes(direct?.choice)
			? direct.choice
			: Number.isFinite(direct?.noul)
				? "score"
				: "unknown",
		confidence: level(confidence),
		topicLevel: level(answers?.thread?.confidence),
		linkLevel: level(answers?.relation?.confidence),
		...topicSummary(answers),
		external: external(),
		intent: pick("intent", ["spending", "household", "remember", "help"]),
		relation: pick("relation", ["advice", "continuation", "spending_detail", "independent"]),
		evidence: pick("evidence", [
			"analysis",
			"resume_analysis",
			"previous_result",
			"consult",
			"period_total",
			"compare_periods",
			"card",
			"resume_card",
			"local",
			"none",
		]),
	};
}
// Only vetted, fixed prefixes on main. Never accept scripts or conversational text from inputs.
async function probeFor(id) {
	if (!/^(?:SK|RC)[0-9]{2}$/.test(id)) return;
	const { runnerImport } = await import("vite");
	const {
		module: { allProbes: probes, probeLabels, recipientCheck, recipientSetup },
	} = await runnerImport("./tests/evals/secretary-probes.ts");
	if (!Object.hasOwn(probes, id)) throw Error();
	return {
		count: probes[id].length,
		fixedStart: !!recipientSetup[id],
		labels: new Set(probeLabels),
		check: (rows) => recipientCheck(id, rows),
	};
}
export function observe(data, probe, seen, calls) {
	const { index, observation } = data;
	if (
		!probe ||
		index !== seen.length ||
		index >= probe.count ||
		calls !== data.calls ||
		(probe.fixedStart && index === 0 ? calls !== 0 : calls < 1) ||
		calls > maxCalls ||
		!Array.isArray(observation) ||
		observation.length > probe.labels.size ||
		!observation.every((label) => probe.labels.has(label))
	)
		throw Error();
	seen.push(observation);
}

async function replay({ id, scenario, probe, config, service, meter }) {
	const kind = scenario ? "scenario" : probe ? "probe" : "case";
	if (config.candidate) {
		try {
			await isolatedTrial(id, kind, service);
		} catch {
			meter.reason ||= "隔離環境での実行失敗";
		}
	} else await runHarness(id, kind, service);
}

export async function trial(id, config, fetcher) {
	const scenario = scenarioRecorder(id);
	const probe = await probeFor(id);
	const seen = [];
	if (!scenario && !probe && !(await caseIds()).includes(id)) throw Error();
	const { meter, infer } = liveBudget(config, scenario ? "scenario" : "conversation", fetcher);
	const decisions = [];
	let result;
	function report(url, data) {
		if (meter.reason || result) throw Error();
		if (scenario) {
			if (url !== "https://eval.invalid/scenario") throw Error();
			scenario.record(data, meter.calls, decisions.length);
		} else if (url === "https://eval.invalid/observation") {
			observe(data, probe, seen, meter.calls);
		} else {
			if (url !== "https://eval.invalid/report" || probe || meter.calls !== data.calls)
				throw Error();
			result = validate(data, id);
		}
		return new Response(null, { status: 204 });
	}
	async function service(request) {
		try {
			const data = await request.json();
			if (
				scenario &&
				request.url === "https://eval.invalid/begin" &&
				!meter.calls &&
				!meter.reason
			) {
				scenario.begin();
				return new Response(null, { status: 204 });
			}
			if (request.url !== "https://eval.invalid/infer") return report(request.url, data);
			if (result || data.provider !== "google-ai-studio") throw Error();
			const model = resolveModel(data);
			if (config.candidate) validateQuery(model, data.query);
			const reply = await infer(model, data.query);
			if (model === DECISION_MODEL) decisions.push(decisionSummary(reply.answers));
			return Response.json(reply);
		} catch {
			meter.reason ||= "評価の入力または出力";
			return new Response(null, { status: 400 });
		}
	}
	await replay({ id, scenario, probe, config, service, meter });
	if (scenario) return { scenario: { ...scenario.summary(meter, process.exitCode), decisions } };
	if (probe) {
		const reason =
			meter.reason ||
			(seen.length !== probe.count || process.exitCode ? "観測の途中で終了" : probe.check(seen));
		return { prefix: { id, calls: meter.calls, seen, decisions, reason } };
	}
	if (
		!result ||
		meter.reason ||
		result.calls !== meter.calls ||
		(process.exitCode && !Object.values(result.flags).some(Boolean))
	)
		return { reason: meter.reason || "会話試験が完了しませんでした" };
	return { result: { ...result, decisions } };
}

if (import.meta.main && process.argv[2] === "--scenarios") {
	const { readFileSync } = await import("node:fs");
	const { runnerImport } = await import("vite");
	const {
		module: { gate },
	} = await runnerImport("./tests/evals/scenarios/index.ts");
	try {
		const rows = readFileSync(0, "utf8")
			.trim()
			.split("\n")
			.filter(Boolean)
			.map((line) => JSON.parse(line));
		const result = gate(rows);
		process.stdout.write(`${JSON.stringify(result)}\n`);
		if (!result.passed) process.exitCode = 1;
	} catch {
		process.stderr.write(
			"通し評価の形式・版・実行回数を確認してください。未完の試行は合算できません。\n",
		);
		process.exitCode = 1;
	}
} else if (import.meta.main && process.argv[2] === "--summary") {
	const { readFileSync } = await import("node:fs");
	const rows = readFileSync(0, "utf8")
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line));
	process.stdout.write(JSON.stringify(aggregate(rows, await caseIds())));
} else if (import.meta.main) {
	const candidate = process.env.CANDIDATE;
	const revision = candidate
		? { sha: candidate, harness: process.env.GITHUB_SHA, candidate: true }
		: { sha: process.env.GITHUB_SHA };
	const { result, reason, prefix, scenario } = await trial(process.env.TRIAL, {
		candidate,
		gatewayId: "ai-family-assistant",
		accountId: process.env.CLOUDFLARE_ACCOUNT_ID,
		token: process.env.CF_IMPROVEMENT_GATEWAY_TOKEN,
	}).catch(() => ({ reason: "評価の設定またはケースID" }));
	const passed = scenario
		? scenario.assessment.status === "pass"
		: prefix
			? !prefix.reason
			: result && !Object.values(result.flags).some(Boolean) && !process.exitCode;
	const summary = scenario
		? `シナリオ評価\n\n${JSON.stringify({ ...scenario, config: candidate ? `secretary-v20-pr-${process.env.GITHUB_SHA}` : "secretary-v20", ...revision, run: process.env.GITHUB_RUN_ID })}\n`
		: prefix
			? `部分観測（通しの合否には含めません）\n\n${JSON.stringify({ ...prefix, ...revision, run: process.env.GITHUB_RUN_ID })}\n`
			: result
				? `会話評価 ${passed ? "合格" : "未達"}\n\n${JSON.stringify({ ...result, ...revision, run: process.env.GITHUB_RUN_ID })}\n`
				: `会話評価 未判定　${reason}\n`;
	process.stdout.write(summary);
	if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, summary);
	if (!passed) process.exitCode = 1;
}
