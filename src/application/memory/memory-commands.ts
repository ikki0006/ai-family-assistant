import type { GarbageSchedule } from "../../domain/reminders/collection";
import { eventDetails } from "../../domain/reminders/event-time";
import type { Reminder } from "../../domain/reminders/recurrence";
import { describeRecurrence, formatJst } from "../../domain/reminders/recurrence";

import type { ConversationMessage } from "../conversation/conversation";
import type { MemoryFact } from "../ports/long-term-memory";
type MemoryCommand =
	| { type: "list"; page: number }
	| { type: "schedules"; page: number }
	| { type: "remember"; text: string }
	| { type: "forget"; id: string }
	| { type: "clear" };
export function memoryCommand(text: string): MemoryCommand | null {
	const t = text.trim().replace(/[？?。！!]+$/, "");
	const list = /^記憶一覧(?:\s+(\d+))?$/.exec(t);
	if (list) return { type: "list", page: Math.max(1, Number(list[1] ?? 1)) };
	const schedules = /^予定一覧\s+(\d+)$/.exec(t);
	if (schedules) return { type: "schedules", page: Math.max(1, Number(schedules[1] ?? 1)) };
	const remember = /^覚えて[:：]\s*([\s\S]+)$/.exec(t);
	if (remember?.[1]) return { type: "remember", text: remember[1] };
	const forget = /^記憶削除\s+([0-9a-f-]{36})$/.exec(t);
	if (forget?.[1]) return { type: "forget", id: forget[1] };
	if (t === "記憶全消去") return { type: "clear" };
	return null;
}
export function memoryInventory(facts: MemoryFact[], page: number): string {
	const pages = Math.max(1, Math.ceil(facts.length / 4));
	const selected = facts.slice((page - 1) * 4, page * 4);
	return `長期記憶：${facts.length}件（${page}/${pages}ページ）\n${selected.map((f) => `・${f.text}\nID: ${f.id}${f.expiresAt ? `\n期限: ${formatJst(f.expiresAt)}` : ""}`).join("\n\n") || "このページに記憶はありません。"}\n\n会話原文は別に30日間保持します。自動整理前の発言はこの一覧に含まれません。\n「記憶一覧 2」で次のページ、「記憶削除 ID」で削除できます。`;
}
export function scheduleInventory(
	reminders: Reminder[],
	garbage: GarbageSchedule | null,
	page: number,
	now: number,
): string {
	const status = { active: "有効", paused: "停止中", done: "完了", deleted: "削除済み" };
	const entries = reminders
		.filter((r) => r.status !== "deleted")
		.map(
			(r) =>
				`・${r.title}（${describeRecurrence(r)}・${status[r.status]}）\n${r.status === "done" ? "最終通知" : "次回通知"}: ${formatJst(r.next_at)}${eventDetails(r)}`,
		);
	if (garbage) entries.push(...garbageInventory(garbage, now));
	return `登録スケジュール（日本時間・${page}/${Math.max(1, Math.ceil(entries.length / 4))}ページ）\n\n${entries.slice((page - 1) * 4, page * 4).join("\n\n") || "このページに予定はありません。"}\n\n「予定一覧 2」で次のページを確認できます。停止中の通知は送信されません。`;
}
// Organization must also find the previous key when a correction has no shared terms.
export function organizationCandidates(facts: MemoryFact[], text: string): MemoryFact[] {
	const chars = Array.from(text);
	const terms = new Set(chars.slice(0, -1).map((c, i) => c + (chars[i + 1] ?? "")));
	return [...facts]
		.map((f) => ({ f, score: [...terms].filter((t) => f.text.includes(t)).length }))
		.sort((a, b) => b.score - a.score || b.f.updatedAt - a.f.updatedAt)
		.slice(0, 8)
		.map((v) => v.f);
}

export function scopedFacts(facts: MemoryFact[], owner: string | null | undefined, now: number) {
	return facts.filter(
		(f) =>
			f.sourceIds.length &&
			(f.expiresAt === null || f.expiresAt > now) &&
			(f.subject === "family" || (owner && owner !== "unknown" && f.subject === owner)),
	);
}
function tokens(text: string) {
	const words =
		text
			.normalize("NFKC")
			.toLowerCase()
			.match(/[\p{Script=Han}]{2,}|[ァ-ヶー]{3,}|[a-z]{3,}/gu) ?? [];
	const tokens = new Set<string>();
	for (const word of words) {
		const size = /^\p{Script=Han}/u.test(word) ? 2 : 3;
		for (let i = 0; i <= word.length - size; i++) tokens.add(word.slice(i, i + size));
	}
	return tokens;
}
export function relevantMemories(
	facts: MemoryFact[],
	text: string,
	owner: string | null,
	now: number,
) {
	const terms = tokens(text);
	if (!terms.size) return [];
	return scopedFacts(facts, owner, now)
		.map((f) => ({ f, score: [...tokens(f.text)].filter((t) => terms.has(t)).length }))
		.filter((v) => v.score > 0)
		.sort((a, b) => b.score - a.score || b.f.updatedAt - a.f.updatedAt)
		.slice(0, 8)
		.map((v) => v.f);
}
function garbageInventory(garbage: GarbageSchedule, now: number): string[] {
	const entries: string[] = [];
	const today = new Date(now + 9 * 3600000).toISOString().slice(0, 10);
	entries.push(
		`・ゴミ出し通知：有効な夜のまとめで翌日分、朝のまとめで当日分（日本時間）\n収集設定の期間: ${garbage.validFrom}〜${garbage.validThrough}${today > garbage.validThrough ? "（期限切れ）" : today < garbage.validFrom ? "（開始前）" : ""}`,
	);
	for (const rule of garbage.rules)
		entries.push(
			`・${rule.label}: ${rule.weeks?.length ? `第${rule.weeks.join("・")}` : "毎週"}${"日月火水木金土"[rule.weekday]}曜日`,
		);
	for (const [date, labels] of Object.entries(garbage.overrides).sort())
		if (date >= today) entries.push(`・${date}の収集例外: ${labels.join("、") || "収集なし"}`);

	return entries;
}

export function proposeRemoval(facts: MemoryFact[], latest: ConversationMessage, now: number) {
	const matches = relevantMemories(facts, latest.text, latest.speaker, now);
	const fact = matches.length === 1 ? matches[0] : undefined;
	if (!fact)
		return {
			answer:
				"削除する記憶を一つに絞れませんでした。記憶一覧で確認し、「記憶削除 ID」と送ってください。",
		};
	return {
		operation: { action: "confirm_erase" as const, target: removalTarget(fact, latest.id) },
	};
}
export function removalTarget(fact: MemoryFact, source: string) {
	return {
		id: fact.id,
		source,
		updatedAt: fact.updatedAt,
		text: fact.text,
		personal: fact.subject !== "family",
	};
}
