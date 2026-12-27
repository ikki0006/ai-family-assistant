import type { Preferences, Slot } from "../../domain/proactive/schedule";
import { formatJst } from "../../domain/reminders/recurrence";
import type { OpenAction } from "../../domain/threads/thread";
import type { CalendarEvent } from "../ports/family-calendar";
import type { TextGenerator } from "../ports/text-generator";
import { briefingPrompt } from "../prompts/briefings";

type Candidate = { key: string; text: string } & (
	| { kind: "topic"; topic: OpenAction }
	| { kind: "calendar"; start: string }
);
export type Suggestion = Candidate & { message: string };
export function candidates(
	p: Preferences,
	slot: Slot,
	now: number,
	topics: OpenAction[],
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
function eligible(topic: OpenAction, now: number, p: Preferences, slot: Slot, deferred: boolean) {
	if (/(?:円|ドル|[¥￥$]|https?:|www\.|パスワード|口座|暗証|秘密|クレジット)/iu.test(topic.action))
		return false;
	if (topic.revisitAt !== null) return topic.revisitAt <= now;
	return (deferred || slot.kind !== "extra" || p.level === "active") && now - topic.at >= 3600000;
}
function upcoming(event: CalendarEvent, now: number, p: Preferences, slot: Slot) {
	if (event.allDay || /(?:予定あり|非公開)$/.test(event.title)) return false;
	const at = Date.parse(`${event.start.replace(" ", "T")}:00+09:00`);
	const hours = slot.kind !== "extra" ? 36 : p.level === "active" ? 6 : 2;
	return at - now >= 15 * 60000 && at - now <= hours * 3600000;
}
const hints = {
	route: "移動時間と出発時刻を確認しておきませんか？",
	pack: "持ち物を今のうちに確認しておきませんか？",
	prepare: "事前に必要な準備を一緒に整理しましょうか？",
};
function phrase(item: Candidate, hint: unknown) {
	if (item.kind === "topic")
		return hint === "discuss"
			? `この前の「${item.text}」、そろそろ続きを相談しませんか？`
			: undefined;
	if (hint !== "route" && hint !== "pack" && hint !== "prepare") return;
	return `${item.start.slice(5).replace("-", "/")}の「${item.text}」に向けて、${hints[hint]}`;
}
export async function chooseSuggestion(
	items: Candidate[],
	p: Preferences,
	now: number,
	generator?: TextGenerator,
): Promise<Suggestion | undefined> {
	if (!generator || !items.length) return;
	try {
		const content = JSON.stringify({
			now: formatJst(now),
			level: { quiet: "控えめ", standard: "標準", active: "積極的" }[p.level],
			candidates: items.map((i, index) => ({
				index,
				kind: i.kind,
				text: i.text,
				at: i.kind === "calendar" ? i.start : formatJst(i.topic.at),
			})),
		});
		const raw = await generator.generate({
			system: briefingPrompt,
			messages: [{ role: "user", content }],
		});
		const { index, hint } = JSON.parse(
			raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, ""),
		) as { index: unknown; hint: unknown };
		if (typeof index !== "number" || !Number.isSafeInteger(index)) return;
		const item = items[index];
		if (!item) return;
		const message = phrase(item, hint);
		return message ? { ...item, message } : undefined;
	} catch {
		return;
	}
}
