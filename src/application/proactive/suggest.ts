import type { Preferences, Slot } from "../../domain/proactive/schedule";
import { formatJst } from "../../domain/reminders/recurrence";
import type { OpenAction } from "../../domain/threads/thread";
import type { CalendarEvent } from "../ports/family-calendar";
import type { TextGenerator } from "../ports/text-generator";
import { briefingPrompt, budgetHint, investigationHint } from "../prompts/briefings";

export type Topic = OpenAction & { reminderAt?: number };
type Candidate = { key: string; text: string } & (
	| { kind: "topic"; topic: Topic }
	| { kind: "calendar"; start: string }
	| { kind: "improvement"; symptom: string }
);
export type Suggestion = Candidate & { message: string; budget?: boolean };
export function candidates(
	p: Preferences,
	slot: Slot,
	now: number,
	topics: Topic[],
	events: CalendarEvent[],
	deferred: ReadonlySet<string> = new Set(),
): Candidate[] {
	const result: Candidate[] = [];
	for (const topic of p.conversations ? topics : []) {
		if (!eligible(topic, now, p, slot, deferred.has(topic.source))) continue;
		result.push({ kind: "topic", text: topic.action, topic, key: `topic:${topic.source}` });
	}
	for (const event of p.preparation ? events : []) {
		if (!upcoming(event, now, p, slot)) continue;
		result.push({
			kind: "calendar",
			start: event.start,
			text: event.title,
			key: `calendar:${event.start}:${event.title}`,
		});
	}
	return result;
}
const sensitive = /(?:円|ドル|[¥￥$]|https?:|www\.|パスワード|口座|暗証|秘密|クレジット)/iu;
function eligible(topic: OpenAction, now: number, p: Preferences, slot: Slot, deferred: boolean) {
	if (sensitive.test(topic.action)) return false;
	if (topic.revisitAt !== null) return topic.revisitAt <= now;
	return (deferred || slot.kind !== "extra" || p.level === "active") && now - topic.at >= 3600000;
}
function upcoming(event: CalendarEvent, now: number, p: Preferences, slot: Slot) {
	if (sensitive.test(event.title) || event.allDay || /(?:予定あり|非公開)$/.test(event.title))
		return false;
	const at = Date.parse(`${event.start.replace(" ", "T")}:00+09:00`);
	const hours = slot.kind !== "extra" ? 36 : p.level === "active" ? 6 : 2;
	return at - now >= 15 * 60000 && at - now <= hours * 3600000;
}
const hints = {
	route: "乗り換えや徒歩の時間も含めて、出発時刻を確認しておくと安心です。",
	pack: "必要な持ち物を今のうちにまとめておくと安心です。",
	prepare: "集合場所や事前に済ませたいことを確認しておくと安心です。",
};
function phrase(item: Candidate, hint: unknown, budget: boolean) {
	if (item.kind === "improvement")
		return hint === "discuss"
			? `${item.symptom}可能性が何度かあります。原因を調べて改善案を出しましょうか？\nよければこのメッセージに「お願い」と返信してください。`
			: undefined;
	if (item.kind === "topic" && item.topic.reminderAt) {
		return hint === "discuss"
			? `${formatJst(item.topic.reminderAt)}（日本時間）の通知はまだ必要ですか？ 必要ならこのメッセージに返信してください。`
			: undefined;
	}
	if (hint === "budget" && budget)
		return `「${item.text}」に向けて、必要な費用と支払いの時期を家族で確認しませんか？`;
	if (item.kind === "topic")
		return hint === "discuss"
			? `この前の「${item.text}」、そろそろ続きを相談しませんか？`
			: undefined;
	if (hint !== "route" && hint !== "pack" && hint !== "prepare") return;
	return `${item.start.slice(5).replace("-", "/")}の「${item.text}」に向けて、${hints[hint]}\n相談するときは、予定名も添えてくださいね。`;
}
function candidateTime(item: Candidate) {
	if (item.kind === "calendar") return item.start;
	if (item.kind === "topic") return formatJst(item.topic.at);
}
export async function chooseSuggestion(
	items: Candidate[],
	p: Preferences,
	now: number,
	generator: TextGenerator,
	budget = false,
): Promise<
	| { choice: Suggestion; decision: "selected" }
	| { choice?: undefined; decision: "failed" | "declined" }
> {
	try {
		const content = JSON.stringify({
			now: formatJst(now),
			level: { quiet: "控えめ", standard: "標準", active: "積極的" }[p.level],
			candidates: items.map((i, index) => ({
				index,
				kind: i.kind,
				text: i.text,
				at: candidateTime(i),
			})),
		});
		const raw = await generator.generate({
			system: [
				briefingPrompt,
				budget && budgetHint,
				items.some((i) => i.kind === "improvement") && investigationHint,
			]
				.filter(Boolean)
				.join("\n"),
			messages: [{ role: "user", content }],
		});
		const { index, hint } = JSON.parse(
			raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, ""),
		) as { index: unknown; hint: unknown };
		if (index === null) return { decision: "declined" };
		if (typeof index !== "number" || !Number.isSafeInteger(index)) return { decision: "failed" };
		const item = items[index];
		if (!item) return { decision: "failed" };
		const message = phrase(item, hint, budget);
		return message
			? {
					choice: { ...item, message, ...(hint === "budget" ? { budget: true } : {}) },
					decision: "selected",
				}
			: { decision: "failed" };
	} catch {
		return { decision: "failed" };
	}
}
