export const message = {
	id: "line-id",
	speaker: "private-user",
	role: "user" as const,
	text: "公園は？",
	occurredAt: 123,
	day: "2026-01-01",
};
export const input = {
	passive: true,
	recent: [message],
	candidates: [{ id: "internal-thread", messages: [message] }],
};
export const yes = { noul: 0.99, confidence: 0.99 };
export const no = { noul: 0.01, confidence: 0.99 };
export const result = {
	directed_to_bot: no,
	should_participate: no,
	schedule_read: no,
	thread: { choice: "t0", confidence: 0.91 },
};

// Keep message IDs and reply text explicit in each synthetic case.
export function exchange(reply: { id: string; text?: string }, next: { id: string; text: string }) {
	return [message, { ...message, ...reply, role: "assistant" as const }, { ...message, ...next }];
}
