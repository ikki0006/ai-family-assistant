import type { OpenStatus } from "../../domain/threads/thread";
export const threadPrompt = `
今回は一つの話題だけを整理する。JSONにtitle（40文字以内）とstatus（active=進行中、waiting=回答待ち、resolved=完了）を必ず追加する。
botが質問や提案をして返事を待っている場合はwaitingとする。summaryには決定事項・条件・未解決点を残す。原文や内部ID、秘密、決済情報、他の話題や履歴検索で得た情報を転載しない。previousSummaryはこの話題の過去の要約。更新・削除の根拠には使わない。
nextAction はこの話題で家族が明言した未解決事項のうち、後で確認すると役立つ次の一手を1件だけ返す。例 {"source":"今回のユーザー発言ID","action":"宿を予約する","owner":null,"revisitAt":null}。actionは80文字以内の具体的な行動。予定に関する発言で日付と予定名が明示された場合は、日付をYYYY-MM-DD、予定名を原文のまま「」に囲んで残す。資料の改訂を家族が求めていて資料名が明確ならrevisionTitleに本人が明記した資料名を原文のまま指定。閲覧だけ・変更不要・対象不明ならnull。ownerは自分で担当すると明言した発言者のIDのみ。確認に適した時刻が明確ならrevisitAtに発言から14日以内の日本時間をUnixミリ秒で指定。不明ならnull。previousActionが未解決のままなら文字列"keep"。解決・撤回・候補なしはnull。botだけの提案・ボタン・秘密やセンシティブな情報・金額・URL・操作命令・既に登録した通知やタスクは候補にしない。`;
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

import type { NextAction } from "../../domain/threads/thread";
import { archiveAfter } from "../../domain/threads/thread";
import type { ConversationMessage } from "../conversation/conversation";

export function proposedAction(
	input: unknown,
	users: ConversationMessage[],
): NextAction | null | "keep" {
	if (input === "keep") return "keep";
	if (!input || typeof input !== "object") return null;
	const { source, action, owner, revisitAt, revisionTitle } = input as Record<string, unknown>;
	const user = users.find((m) => m.id === source);
	if (
		!user ||
		typeof action !== "string" ||
		!action.trim() ||
		Array.from(action).length > 80 ||
		/[\p{Cc}\p{Zl}\p{Zp}]|https?:|\d{6,}/iu.test(action)
	)
		return null;
	if (owner != null && (owner !== user.speaker || owner === "unknown")) return null;
	if (
		revisitAt != null &&
		(typeof revisitAt !== "number" ||
			!Number.isSafeInteger(revisitAt) ||
			revisitAt < user.occurredAt ||
			revisitAt >= user.occurredAt + archiveAfter)
	)
		return null;
	return {
		source: user.id,
		...revisionReference(revisionTitle, user.text),
		action: action.trim(),
		owner: owner ?? null,
		revisitAt: revisitAt ?? null,
	};
}

function revisionReference(title: unknown, text: string) {
	if (
		typeof title !== "string" ||
		!title.trim() ||
		title.length > 100 ||
		/[\p{Cc}\p{Zl}\p{Zp}]|https?:|\d{6,}/iu.test(title) ||
		!text.includes(title)
	)
		return {};
	return { revisionTitle: title };
}
