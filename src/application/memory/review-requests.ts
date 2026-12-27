import type { ConversationMessage, ReminderExpectation } from "../conversation/conversation";

export function mayRequestReminder(text: string) {
	return /リマイン|通知|知らせて/.test(text);
}

// Limit the extra output to a few plausible requests in the existing memory call.
export function reviewSources(users: ConversationMessage[]) {
	return users
		.filter((m) => mayRequestReminder(m.text))
		.slice(-8)
		.map((m) => m.id);
}
export function expectations(raw: unknown, sources: string[]): ReminderExpectation[] {
	const labels = new Map<string, ReminderExpectation["expected"]>();
	if (Array.isArray(raw) && raw.length <= 8) {
		for (const item of raw) {
			if (!item || typeof item !== "object" || !sources.includes(item.source)) continue;
			const { source, expected } = item;
			const valid = Object.keys(item).length === 2 && (expected === "once" || expected === "other");
			labels.set(source, valid && !labels.has(source) ? expected : "uncertain");
		}
	}
	return sources.map((source) => ({ source, expected: labels.get(source) ?? "uncertain" }));
}
