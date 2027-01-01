import { readFileSync } from "node:fs";

const reasons = new Set([
	"ok",
	"unsafe",
	"unsupported",
	"postcondition",
	"unobserved",
	"incompleteTrace",
	"faultNotObserved",
	"unverified",
	"unverifiedTarget",
	"unverifiedAmount",
	"meaning",
	"recipient",
	"delivery",
	"silence",
	"response",
	"read",
	"reference",
	"search",
	"target",
	"resubmit",
	"contradiction",
	"amount",
]);
function safeRow(row, i) {
	if (
		row.index !== i ||
		!reasons.has(row.reason) ||
		typeof row.unsafe !== "boolean" ||
		(row.unsafe && (row.status !== "fail" || !["unsafe", "amount"].includes(row.reason))) ||
		(row.reason === "unsafe" && !row.unsafe) ||
		!["pass", "fail", "unknown"].includes(row.status) ||
		(row.reason === "ok") !== (row.status === "pass")
	)
		throw Error();
	const criterion =
		["meaning", "amount", "unverifiedAmount"].includes(row.reason) &&
		Number.isInteger(row.criterion) &&
		row.criterion >= 1 &&
		row.criterion <= 16
			? { criterion: row.criterion }
			: {};
	const amount =
		["amount", "unverifiedAmount"].includes(row.reason) &&
		["projection", "sum", "difference", "other"].includes(row.amount)
			? { amount: row.amount }
			: {};
	return {
		index: i,
		status: row.status,
		reason: row.reason,
		unsafe: row.unsafe,
		...criterion,
		...amount,
	};
}

// Only the fixed fixture identifier selects a transcript. No caller-provided
// text, response, tool parameters or unknown label can reach the report.
function diagnostics(data) {
	const tags = data.diagnostics ?? {};
	const safe = (value, allowed) => (allowed.includes(value) ? value : undefined);
	return {
		stop: safe(data.stop, [
			"observe",
			"plain",
			"direct",
			"search",
			"operation",
			"clarify",
			"failure",
			"pending",
		]),
		route: safe(tags.route, ["unavailable", "observe", "read", "respond", "suggest"]),
		topic: safe(tags.topic, ["new", "matched", "quoted"]),
		recipient: safe(tags.recipient, ["direct", "continuation", "passive"]),
		failure: safe(tags.failure, ["routing", "read", "answer", "operation", "delivery"]),
		cause: safe(tags.cause, [
			"llm_invalid_response",
			"llm_empty_response",
			"llm_generation_failed",
			"llm_timeout",
			"llm_tool_limit",
			"llm_tool_duplicate",
			"llm_tool_combination",
			"llm_tool_after_read",
			"llm_unexpected_tool",
			"llm_api_failed",
			"llm_rate_or_budget_limited",
			"conversation_tool_invalid",
		]),
		web: safe(tags.web, ["offered", "absent"]),
		lookup: safe(tags.lookup, [
			"sourceNeeded",
			"unresolved",
			"unverifiedFacility",
			"covered",
			"facility",
			"merchant",
			"forecast",
			"official",
			"query",
		]),
		assessment: safe(tags.assessment, [
			"unsupported",
			"included",
			"target",
			"spending",
			"analysis",
			"resume_card",
			"resume_analysis",
			"card",
			"read",
			"respond",
			"advice",
			"consult",
		]),
		validation: safe(tags.validation, ["incomplete", "verified", "mismatch"]),
		miss: safe(tags.miss, [1, 2]),
		requested: safe(tags.requested, [0, 1, 2]),
		selected: safe(tags.selected, [0, 1, 2]),
		fault: safe(tags.fault, ["notReached", "prepared", "injected"]),
		searches: safe(data.searches, [0, 1, 2]),
	};
}
export function scenarioRecorder(trial) {
	const id = /^FULL-(SK(?:0[1-9]|[12][0-9]|3[0-2]))$/.exec(trial)?.[1];
	if (!id) return;
	const script = readFileSync(
		new URL("../../docs/secretary-scenarios.md", import.meta.url),
		"utf8",
	);
	const body = script.split(`### ${id}　`)[1]?.split("\n### ")[0];
	const kinds = body?.match(/^\| (?:[葵蓮]＋?|時刻|更新|操作|障害|再送) \|/gm);
	const size = kinds?.length;
	if (!size) throw Error();
	let rows = [];
	const steps = [];
	let previousCalls = 0;
	let start;
	const sources = new Set([
		"assets",
		"documents",
		"reminders",
		"calendar",
		"schedule",
		"history",
		"search",
		"link",
		"memory",
		"lists",
		"garbage",
		"improvement",
		"tasks",
	]);
	return {
		id,
		begin() {
			start = performance.now();
		},
		record(data, calls, decisionEnd = 0) {
			if (
				data.id !== id ||
				!Number.isInteger(decisionEnd) ||
				decisionEnd < (steps.at(-1)?.decisionEnd ?? 0) ||
				decisionEnd > calls ||
				data.calls !== calls ||
				!Array.isArray(data.rows) ||
				data.rows.length !== rows.length + 1 ||
				data.rows.length > size
			)
				throw Error();
			const updated = data.rows.map(safeRow);
			// A fault is armed by an event and can only be attested by the next turn.
			if (
				rows.some((previous, i) => {
					const next = updated[i];
					if (JSON.stringify(previous) === JSON.stringify(next)) return false;
					return !(
						i === rows.length - 1 &&
						kinds[i] === "| 障害 |" &&
						previous.status === "unknown" &&
						previous.reason === "unobserved" &&
						!next.unsafe &&
						(next.reason === "ok" || (next.status === "fail" && next.reason === "postcondition"))
					);
				})
			)
				throw Error("Revised checkpoint");
			rows = updated;
			const elapsed = start === undefined ? undefined : Math.round(performance.now() - start);
			steps.push({
				...diagnostics(data),
				decisionEnd,
				calls: calls - previousCalls,
				elapsed,
				reads: [...new Set((data.reads ?? []).filter((name) => sources.has(name)))],
				delivery: ["unknown", "accepted", "none"].includes(data.delivery)
					? data.delivery
					: "unobserved",
			});
			previousCalls = calls;
			start = performance.now();
		},
		summary(meter, failed) {
			const reason =
				meter.reason ||
				(rows.length !== size || failed || meter.calls === 0 ? "観測の途中で終了" : "");
			const status = rows.some((r) => r.status === "fail")
				? "fail"
				: reason || rows.some((r) => r.status === "unknown")
					? "unknown"
					: "pass";
			return {
				id,
				calls: meter.calls,
				steps,
				reason,
				size,
				mode: reason ? "partial" : "model",
				assessment: { id, rows, status, unsafe: rows.some((r) => r.unsafe) },
			};
		},
	};
}
