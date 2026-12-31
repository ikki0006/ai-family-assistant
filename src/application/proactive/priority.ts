import { formatJst } from "../../core/jst";
import type { WeatherAdvice } from "../../domain/proactive/weather";
import type { Decision } from "../ports/briefings";
import type { Suggestion as AgentSuggestion, Candidate } from "./suggest";
export type Suggestion = AgentSuggestion | WeatherAdvice;
export type Selection = {
	trace?: import("../../domain/proactive/schedule").WeatherTrace | undefined;
	decision: Decision;
	choice?: Suggestion | undefined;
	linked?: boolean | undefined;
};
function urgent(choice: Candidate, now: number) {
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
export function shortlist(items: Candidate[], now: number, hasAdvice: boolean) {
	const choices = hasAdvice ? items.filter((i) => urgent(i, now)) : items;
	return [
		...choices.filter((i) => i.kind === "topic").slice(0, 8),
		...choices.filter((i) => i.kind === "calendar").slice(0, 8),
		...choices.filter((i) => i.kind === "improvement").slice(0, 1),
	];
}
