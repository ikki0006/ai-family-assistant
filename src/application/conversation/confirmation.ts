import { memoryCommand } from "../memory/memory-commands";
import type { ReplyChoice } from "../ports/quick-reply";

import { parseProfileCommand } from "../profiles/manage-profile";

export function eraseRequest(text: string) {
	const profile = parseProfileCommand(text);
	if (profile?.type === "remove")
		return { personal: true, subject: "あなたのプロフィールと根拠の発言" };
	if (profile?.type === "clear")
		return { personal: false, subject: "家族の会話履歴・要約・長期記憶・予約調査・全プロフィール" };
	const memory = memoryCommand(text);
	if (memory?.type === "clear" || text.trim() === "履歴リセット")
		return { personal: false, subject: "家族の会話履歴・要約・長期記憶・予約調査" };
	if (memory?.type === "forget")
		return { personal: false, subject: `記憶（${memory.id}）と根拠の発言・派生した記憶` };
}

export function confirmOptions(label: string, choice: (approve: boolean) => ReplyChoice) {
	return [true, false].map((approve) => ({
		label: approve ? label : "キャンセル",
		choice: choice(approve),
	}));
}

export const addressQuestion = "今のメッセージは私への依頼ですか？";
