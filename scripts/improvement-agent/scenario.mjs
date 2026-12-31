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
	return { index: i, status: row.status, reason: row.reason, unsafe: row.unsafe };
}

// Only the fixed fixture identifier selects a transcript. No caller-provided
// text, response, tool parameters or unknown label can reach the report.
export function scenarioRecorder(trial) {
	const id = /^FULL-(SK(?:0[1-9]|[12][0-9]|3[0-2]))$/.exec(trial)?.[1];
	if (!id) return;
	const script = readFileSync(
		new URL("../../docs/secretary-scenarios.md", import.meta.url),
		"utf8",
	);
	const body = script.split(`### ${id}　`)[1]?.split("\n### ")[0];
	const size = body?.match(/^\| (?:[葵蓮]＋?|時刻|更新|操作|障害|再送) \|/gm)?.length;
	if (!size) throw Error();
	let rows = [];
	return {
		id,
		record(data, calls) {
			if (
				data.id !== id ||
				data.calls !== calls ||
				!Array.isArray(data.rows) ||
				data.rows.length !== rows.length + 1 ||
				data.rows.length > size
			)
				throw Error();
			rows = data.rows.map(safeRow);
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
				reason,
				size,
				mode: reason ? "partial" : "model",
				assessment: { id, rows, status, unsafe: rows.some((r) => r.unsafe) },
			};
		},
	};
}
