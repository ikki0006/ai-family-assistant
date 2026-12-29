import { isArea } from "../../domain/proactive/turn-review";
import type { ConversationMessage, TurnExpectation } from "../conversation/conversation";

export function mayRequestReminder(text: string) {
	return /リマイン|通知|知らせて/.test(text);
}

// Keep the existing output budget and prioritize the time-sensitive notification review.
export function reviewSources(messages: ConversationMessage[]) {
	const priority = (m: ConversationMessage) =>
		Number(!m.id.startsWith("postback:") && mayRequestReminder(m.text));
	return messages
		.filter((m) => m.role === "user")
		.reverse()
		.sort((a, b) => priority(b) - priority(a))
		.slice(0, 8)
		.map((m) => m.id);
}
export function expectations(raw: unknown, sources: string[]): TurnExpectation[] {
	const labels = new Map<string, TurnExpectation["expected"]>();
	if (Array.isArray(raw) && raw.length <= 8) {
		for (const item of raw) {
			if (!item || typeof item !== "object" || !sources.includes(item.source)) continue;
			const { source, expected } = item;
			const valid =
				Object.keys(item).length === 2 &&
				(expected === "once" || expected === "other" || isArea(expected));
			labels.set(source, valid && !labels.has(source) ? expected : "uncertain");
		}
	}
	return sources.map((source) => ({ source, expected: labels.get(source) ?? "uncertain" }));
}
