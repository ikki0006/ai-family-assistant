// Offsets refer to the same immutable parent, never to the result of a previous edit.
type Change = { start: number; end: number; text: string };
// Older jobs only recorded "incomplete". Never infer why they stopped.
export const verificationStops = {
	incomplete: "完了条件を確認できませんでした。停止理由は記録されていません。",
	insufficient: "承認された範囲では完了条件を確認する根拠が足りませんでした。",
	malformed: "完了判定の応答を読み取れませんでした。",
	disallowed: "追加確認の対象にできない参照先が選ばれたため、処理を止めました。",
	exhausted: "追加確認の上限に達しました。",
};
export type Notice =
	| keyof typeof verificationStops
	| "unchanged"
	| "ambiguous"
	| "invalid"
	| "limit";
export function isVerificationStop(reason: Notice): reason is keyof typeof verificationStops {
	return Object.hasOwn(verificationStops, reason);
}
export type DocumentResult =
	| { kind: "report"; summary: string; notify: true }
	| { kind: "notice"; reason: Notice };
export const documentLimit = 64000;
function notice(reason: Notice): DocumentResult {
	return { kind: "notice", reason };
}

function object(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
function validText(value: unknown): value is string {
	return typeof value === "string" && !/[\uD800-\uDFFF]/u.test(value) && !value.includes("\0");
}
function locate(parent: string, edit: unknown): Change | Notice {
	if (!object(edit) || Object.keys(edit).length !== 2) return "invalid";
	const { before, after } = edit;
	if (
		!validText(before) ||
		!validText(after) ||
		!before.trim() ||
		before.length > 400 ||
		/[\r\n]/.test(before)
	)
		return "invalid";
	const start = parent.indexOf(before);
	if (start < 0 || parent.lastIndexOf(before) !== start) return "ambiguous";
	return { start, end: start + before.length, text: after };
}
function apply(parent: string, edits: unknown[]): DocumentResult {
	if (edits.length > 8) return notice("limit");
	const changes: Change[] = [];
	for (const edit of edits) {
		const change = locate(parent, edit);
		if (typeof change === "string") return notice(change);
		changes.push(change);
	}
	let cursor = 0;
	let body = "";
	let outside = "";
	for (const change of changes.sort((a, b) => a.start - b.start)) {
		if (change.start < cursor) return notice("ambiguous");
		const gap = parent.slice(cursor, change.start);
		outside += gap;
		body += gap + change.text;
		cursor = change.end;
	}
	const tail = parent.slice(cursor);
	const result = body + tail;
	if (result !== parent && !(outside + tail).trim() && !result.includes(parent))
		return notice("ambiguous");
	return completeReport(result, parent);
}
export function completeReport(body: string, parent?: string): DocumentResult {
	if (!validText(body) || !body.trim()) return notice("invalid");
	if (body.length > documentLimit) return notice("limit");
	if (body === parent) return notice("unchanged");
	return { kind: "report", summary: body, notify: true };
}
export function editDocument(parent: string, raw: string): DocumentResult {
	if (raw.length > 8192) return notice("limit");
	let data: unknown;
	try {
		data = JSON.parse(raw.trim().replace(/^`{3}(?:json)?\s*([\s\S]*?)\s*`{3}$/, "$1"));
	} catch {
		return notice("invalid");
	}
	if (!object(data) || Object.keys(data).length !== 1) return notice("invalid");
	if (Array.isArray(data.edits)) return apply(parent, data.edits);
	if (data.uncertain === true) return notice("ambiguous");
	if (!validText(data.append) || !data.append.trim()) return notice("invalid");
	const extra = data.append.trim();
	if (parent.trimEnd().endsWith(extra)) return notice("unchanged");
	return completeReport(`${parent}\n\n${extra}`, parent);
}
