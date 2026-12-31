import { formatJst } from "../../core/jst";
import type { WeatherAdvice } from "../../domain/proactive/weather";
import type { Decision } from "../ports/briefings";
import { type Suggestion as AgentSuggestion, type Candidate, inWindow } from "./suggest";
export type Suggestion =
	| (AgentSuggestion & {
			weather?: WeatherAdvice;
			original?: string;
			options?: NonNullable<import("../jobs/spaces").Menu["options"]>;
	  })
	| WeatherAdvice;
export type Selection = {
	trace?: import("../../domain/proactive/schedule").WeatherTrace | undefined;
	decision: Decision;
	choice?: Suggestion | undefined;
	linked?: boolean | undefined;
};
export function rainWindow(at?: number, until?: number) {
	return at === undefined ? undefined : { from: at, until: until ?? at + 6 * 3600000 };
}
export function overlap(item: Candidate, rainAt?: number, until?: number) {
	const event =
		item.kind === "topic" ? item.topic.preparation : item.kind === "calendar" ? item : undefined;
	return event && inWindow(event, rainWindow(rainAt, until)) ? event.start : undefined;
}
export function withRain(item: Suggestion, weather: WeatherAdvice): Suggestion {
	if (item.kind === "weather" || item.budget || (item.kind === "topic" && item.topic.revision))
		return item;
	const time = overlap(item, weather.rainAt, weather.rainUntil);
	if (!time) return item;
	const changed = item.kind === "topic" && item.topic.preparation?.changed;
	const when = time.slice(5).replace("-", "/");
	const lead = changed
		? `「${item.text}」に関する予定の開始時刻が${when}に変わっています。`
		: `${when}の「${item.text}」は雨の予報と重なります。`;
	return {
		...item,
		weather,
		original: item.message,
		message: `${lead}\n移動するなら、行きの時間帯も確認して、雨を避けやすい交通手段を選べます。\n${weather.message}`,
	};
}
export function urgent(choice: Candidate, now: number) {
	const time =
		choice.kind === "calendar"
			? choice.start
			: choice.kind === "topic"
				? choice.topic.preparation?.start
				: undefined;
	if (time) return time <= formatJst(now + 2 * 3600000);
	const at = choice.kind === "topic" ? choice.topic.reminderAt : undefined;
	return at !== undefined && at > now && at <= now + 2 * 3600000;
}

// A forecast already implies one useful action. Only let a time-sensitive
// preparation compete with it. Keep the forecast out of the model prompt.
export function shortlist(
	items: Candidate[],
	now: number,
	hasAdvice: boolean,
	rainAt?: number,
	rainUntil?: number,
) {
	const choices = hasAdvice
		? items.filter((i) => urgent(i, now) || overlap(i, rainAt, rainUntil))
		: items;
	return [
		...choices.filter((i) => i.kind === "revision").slice(0, 2),
		...choices.filter((i) => i.kind === "topic").slice(0, 8),
		...choices.filter((i) => i.kind === "calendar").slice(0, 8),
		...(choices.some((i) => urgent(i, now))
			? []
			: choices.filter((i) => i.kind === "improvement").slice(0, 1)),
	];
}
