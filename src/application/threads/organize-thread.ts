import type { OpenStatus } from "../../domain/threads/thread";
export const threadPrompt = `
summaryOnlyがtrueなら整理済みの発言の再要約なのでupdates,retire,profilesはすべて空配列にする。今回は一つの話題だけを整理する。JSONにtitle（40文字以内）とstatus（active=進行中、waiting=回答待ち、resolved=完了）を必ず追加する。
summaryには決定事項・条件・未解決点を残す。原文や内部ID、秘密、決済情報、他の話題や履歴検索で得た情報を転載しない。previousSummaryはこの話題の過去の要約。更新・削除の根拠には使わない。`;
export function threadProposal(value: { title?: unknown; status?: unknown }): {
	title: string;
	status: OpenStatus;
} {
	const { title, status } = value;
	if (
		typeof title !== "string" ||
		!title.trim() ||
		Array.from(title).length > 40 ||
		/[\p{Cc}\p{Zl}\p{Zp}]/u.test(title) ||
		(status !== "active" && status !== "waiting" && status !== "resolved")
	)
		throw Error("Invalid thread metadata");
	return { title: title.trim(), status };
}
