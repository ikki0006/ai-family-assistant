import type { Preferences, Slot } from "../../domain/proactive/schedule";
import { formatJst } from "../../domain/reminders/recurrence";
import type { OpenAction } from "../../domain/threads/thread";
import { scopedFacts } from "../memory/memory-commands";
import type { CalendarEvent } from "../ports/family-calendar";
import type { MemoryFact } from "../ports/long-term-memory";
import type { TextGenerator } from "../ports/text-generator";
import { briefingPrompt, budgetHint, investigationHint, jobHint } from "../prompts/briefings";

export type Topic = OpenAction & {
	occurrenceRef?: string | null;
	sourceEvent?: string;
	reminderAt?: number;
	revision?: import("../../domain/jobs/workflow").DocumentRef;
	preparation?: {
		moment: string;
		sequence: number;
		occurrence: string;
		start: string;
		changed: boolean;
		work?: string;
		workVersion?: number;
		currentTitle?: string;
	};
};
export function topicKey(topic: Topic) {
	return topic.preparation?.sequence
		? `change:${topic.source}:${topic.preparation.sequence}:${topic.preparation.moment}`
		: `topic:${topic.source}`;
}
export type Candidate = { key: string; text: string } & (
	| { kind: "topic"; topic: Topic; canPlan?: boolean }
	| { kind: "calendar"; start: string; occurrence?: string }
	| { kind: "improvement"; symptom: string }
	| {
			kind: "revision";
			thread: string;
			ref: import("../../domain/jobs/workflow").DocumentRef;
			summary: string;
	  }
);
// Only canonical preferences reach this background prompt. Never include free text or source ids.
const allowed = [
	["外出", ["屋内", "屋外"]],
	["移動", ["徒歩", "電車", "車"]],
	["時間帯", ["午前", "午後"]],
] as const;
export function topicPreferences(item: Candidate, facts: MemoryFact[], now: number) {
	if (item.kind !== "topic") return [];
	const relevant = scopedFacts(facts, item.topic.owner, now);
	return allowed
		.flatMap(([topic, values]) => {
			if (!item.text.includes(topic)) return [];
			return relevant.filter(
				(f) =>
					f.key === `好み:${topic}` &&
					values.some((value) => f.text === `${topic}は${value}を優先`),
			);
		})
		.slice(0, 2);
}
export type Suggestion = Candidate & {
	preferenceIds?: string[];
	message: string;
	budget?: boolean;
	job?: boolean;
};
export function candidates(
	p: Preferences,
	slot: Slot,
	now: number,
	topics: Topic[],
	events: CalendarEvent[],
	deferred: ReadonlySet<string> = new Set(),
	change?: ActionWindow,
): Candidate[] {
	const result: Candidate[] = [];
	for (const topic of p.conversations ? topics : []) {
		if (!eligible(topic, now, p, slot, deferred.has(topic.source))) continue;
		result.push({
			kind: "topic",
			text: topic.preparation?.currentTitle ?? topic.action,
			topic,
			key: topicKey(topic),
		});
	}
	for (const event of p.preparation ? events : []) {
		if (!upcoming(event, now, p, slot, change)) continue;
		result.push({
			kind: "calendar",
			start: event.start,
			...(event.occurrence ? { occurrence: event.occurrence } : {}),
			text: event.title,
			key: `calendar:${event.start}:${event.occurrence ?? event.title}`,
		});
	}
	return result;
}
export const sensitive = /(?:円|ドル|[¥￥$]|https?:|www\.|パスワード|口座|暗証|秘密|クレジット)/iu;
function eligible(topic: Topic, now: number, p: Preferences, slot: Slot, deferred: boolean) {
	if (sensitive.test(topic.action)) return false;
	if (topic.revisitAt !== null) return topic.revisitAt <= now;
	return (
		(topic.preparation || deferred || slot.kind !== "extra" || p.level === "active") &&
		now - topic.at >= 3600000
	);
}
export type ActionWindow = { from: number; until: number };
export function inWindow(event: { occurrence?: string; start: string }, window?: ActionWindow) {
	if (!window || !event.occurrence) return false;
	const at = Date.parse(`${event.start.replace(" ", "T")}:00+09:00`);
	return at >= window.from && at < window.until;
}
export function upcoming(
	event: CalendarEvent,
	now: number,
	p: Preferences,
	slot: Slot,
	change?: ActionWindow,
) {
	if (sensitive.test(event.title) || event.allDay || /(?:予定あり|非公開)$/.test(event.title))
		return false;
	const at = Date.parse(`${event.start.replace(" ", "T")}:00+09:00`);
	const hours = slot.kind !== "extra" ? 36 : p.level === "active" ? 6 : 2;
	return at - now >= 15 * 60000 && (at - now <= hours * 3600000 || inWindow(event, change));
}
const hints = {
	route: "乗り換えや徒歩の時間も含めて、出発時刻を確認しておくと安心です。",
	pack: "必要な持ち物を今のうちにまとめておくと安心です。",
	prepare: "集合場所や事前に済ませたいことを確認しておくと安心です。",
};
function phrase(item: Candidate, hint: unknown, budget: boolean) {
	if (item.kind === "revision") return hint === "discuss" ? item.summary : undefined;
	if (item.kind === "improvement") return investigationMessage(item, hint);
	if (item.kind === "topic" && hint === "job" && item.canPlan) return item.text;
	if (item.kind === "topic") return topicMessage(item, hint, budget);
	if (hint === "budget" && budget) return budgetMessage(item.text);
	return calendarMessage(item, hint);
}
function investigationMessage(item: Extract<Candidate, { kind: "improvement" }>, hint: unknown) {
	if (hint !== "discuss") return;
	const question =
		item.key === "improvement:analysis"
			? "支出の追加質問で、登録済みの明細を確認しそびれたようです。前の月を引き継いで照会できるよう、処理を調べて改善案を出しましょうか？"
			: item.key === "improvement:delivery"
				? "過去30日で、LINEへの送信を拒否された日が2日以上あります。配信の状況を調べましょうか？"
				: `${item.symptom}可能性が何度かあります。原因を調べて改善案を出しましょうか？`;
	return `${question}\nよければこのメッセージに「お願い」と返信してください。`;
}
function budgetMessage(text: string) {
	return `「${text}」に向けて、必要な費用と支払いの時期を家族で確認しませんか？`;
}
function clarify(text: string, hint: unknown) {
	if (hint === "date") return `「${text}」は、いつ頃を考えていますか？`;
	if (hint === "priority" || hint === "discuss")
		return `「${text}」で一番大事にしたい条件は何ですか？`;
	if (hint === "scope") return `「${text}」はどこまで調べましょうか？`;
}
function topicMessage(item: Extract<Candidate, { kind: "topic" }>, hint: unknown, budget: boolean) {
	if (item.canPlan) return clarify(item.text, hint);
	if (item.topic.reminderAt) {
		return hint === "discuss"
			? `${formatJst(item.topic.reminderAt)}（日本時間）の通知はまだ必要ですか？ 必要ならこのメッセージに返信してください。`
			: undefined;
	}
	if (item.topic.revision)
		return hint === "discuss"
			? `「${item.text}」の件で、スペースの資料（第${item.topic.revision.version}版）を見直しますか？ このメッセージに変更点を返信してください。更新前に内容を確認します。`
			: undefined;
	if (item.topic.preparation)
		return hint === "discuss" ? preparationMessage(item.text, item.topic.preparation) : undefined;
	if (hint === "budget" && budget) return budgetMessage(item.text);
	return hint === "discuss"
		? `この前の「${item.text}」、そろそろ続きを相談しませんか？`
		: undefined;
}
function calendarMessage(item: Extract<Candidate, { kind: "calendar" }>, hint: unknown) {
	if (hint !== "route" && hint !== "pack" && hint !== "prepare") return;
	return `${item.start.slice(5).replace("-", "/")}の「${item.text}」に向けて、${hints[hint]}\n相談するときは、予定名も添えてくださいね。`;
}
function preparationMessage(text: string, prep: NonNullable<Topic["preparation"]>) {
	const when = prep.start.slice(5).replace("-", "/");
	if (prep.currentTitle) return `${when}の「${text}」に向けて、前に相談した準備を見直しますか？`;
	if (prep.changed)
		return `予定の開始時刻が${when}に変わっています。「${text}」について、${prep.work ? "前のおしごとの結果も含めて" : ""}見直しますか？`;
	return `${when}の予定に向けて、「${text}」はもう済みましたか？${prep.work ? "前のおしごとの結果も見直せます。" : ""}`;
}
function candidateTime(item: Candidate) {
	if (item.kind === "calendar") return item.start;
	if (item.kind === "topic") return item.topic.preparation?.start ?? formatJst(item.topic.at);
}
export async function chooseSuggestion(
	items: Candidate[],
	p: Preferences,
	now: number,
	generator: TextGenerator,
	budget = false,
	facts: MemoryFact[] = [],
): Promise<
	| { choice: Suggestion; decision: "selected" }
	| { choice?: undefined; decision: "failed" | "declined" }
> {
	try {
		const hints = items.map((i) => topicPreferences(i, facts, now));
		const content = JSON.stringify({
			now: formatJst(now),
			level: { quiet: "控えめ", standard: "標準", active: "積極的" }[p.level],
			candidates: items.map((i, index) => ({
				index,
				kind: i.kind,
				preferences: hints[index]?.map((f) => f.text),
				text: i.text,
				at: candidateTime(i),
				canPlan: i.kind === "topic" ? i.canPlan : undefined,
				changed: i.kind === "topic" ? i.topic.preparation?.changed : undefined,
			})),
		});
		const raw = await generator.generate({
			system: [
				briefingPrompt,
				budget && budgetHint,
				items.some((i) => i.kind === "topic" && i.canPlan) && jobHint,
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
					choice: {
						...item,
						...(hints[index]?.length
							? { preferenceIds: hints[index].map((f) => `${f.id}/${f.updatedAt}`) }
							: {}),
						message,
						...(hint === "job" ? { job: true } : {}),
						...(hint === "budget" ? { budget: true } : {}),
					},
					decision: "selected",
				}
			: { decision: "failed" };
	} catch {
		return { decision: "failed" };
	}
}
