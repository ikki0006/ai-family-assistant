import { expect, it } from "vitest";
import { completeReport, documentLimit, editDocument } from "../../src/domain/jobs/document-edit";

function edits(...changes: [string, string][]) {
	return JSON.stringify({ edits: changes.map(([before, after]) => ({ before, after })) });
}
it("applies literal edits in parent coordinates without normalizing the untouched Markdown", () => {
	const head = `## 日程 📅\r\n${"- 予定\r\n".repeat(450)}`;
	const tail = "\r\n[出典](https://example.org/path?q=1)\r\n";
	const body = `${head}| 大人 | 500円 |\r\n| 子供 | 300円 |${tail}`;
	expect(completeReport(body)).toMatchObject({ summary: body });
	expect(editDocument(body, edits(["300円", "$&無料"], ["500円", "300円"]))).toMatchObject({
		summary: `${head}| 大人 | 300円 |\r\n| 子供 | $&無料 |${tail}`,
	});
});
it("rejects the entire change for ambiguous, overlapping, missing or invented anchors", () => {
	for (const raw of [
		edits(["開始", "終了"], ["予定", "削除"]),
		edits(["開始", "終了"], ["開始日", "明日"]),
		edits(["開始", "終了"], ["終了", "追加"]),
		edits(["開", "閉"], ["なし", "有り"]),
	]) {
		expect(editDocument("開始日\n予定\n予定", raw)).toEqual({
			kind: "notice",
			reason: "ambiguous",
		});
	}
});
it("never treats a full response, broken JSON, invalid Unicode or mixed instructions as a revision", () => {
	for (const raw of [
		"新しい全文",
		'{"edits":[',
		'{"edits":[],"append":"追加"}',
		edits(["a\nb", "一括"]),
		edits(["a", "\ud800"]),
		edits(["", "x"]),
		'{"edits":[{"before":"a","after":"b","version":1}]}',
	]) {
		expect(editDocument("a\nb", raw)).toEqual({ kind: "notice", reason: "invalid" });
	}
});
it("ignores unchanged results and rejects oversized changes without clipping", () => {
	for (const raw of [edits(), edits(["料金", "料金"]), JSON.stringify({ append: "料金" })]) {
		expect(editDocument("料金", raw)).toEqual({ kind: "notice", reason: "unchanged" });
	}
	expect(editDocument("x".repeat(documentLimit), JSON.stringify({ append: "追記" }))).toEqual({
		kind: "notice",
		reason: "limit",
	});
	expect(completeReport("x".repeat(documentLimit + 1))).toEqual({
		kind: "notice",
		reason: "limit",
	});
});
it("does not permit a full rewrite disguised as separate local edits", () => {
	expect(
		editDocument("見出し\n本文", edits(["見出し", "他の見出し"], ["本文", "別の資料"])),
	).toEqual({ kind: "notice", reason: "ambiguous" });
});
