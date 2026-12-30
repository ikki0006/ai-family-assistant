import { describe, expect, it } from "vitest";
import { routeConversation } from "../../src/application/decisions/route-conversation";

import { nextOccurrence, parseJst } from "../../src/domain/reminders/recurrence";
import { parseWebhook } from "../../src/presentation/router/line-webhook";
const now = Date.parse("2026-10-04T09:00:00Z");
describe("reminder rules", () => {
	it("keeps JST clock and skips missed recurring occurrences", () => {
		expect(nextOccurrence({ kind: "daily", at: now }, now + 2 * 86400000 + 1)).toBe(
			now + 3 * 86400000,
		);
		expect(nextOccurrence({ kind: "weekly", at: now }, now)).toBe(now + 7 * 86400000);
		expect(nextOccurrence({ kind: "once", at: now }, now)).toBeNull();
	});
	it("rejects malformed and normalized impossible dates", () => {
		expect(parseJst("2026-10-04T18:00:00+09:00")).toBe(now);
		for (const value of [
			"2026-02-30T18:00:00+09:00",
			"2026-10-04T25:00:00+09:00",
			"2026-10-04T18:00:00Z",
		])
			expect(() => parseJst(value)).toThrow();
	});
	it("finds deadlines but distinguishes an explicit request", async () => {
		const classify = (text: string, direct: number) =>
			routeConversation(
				{
					passive: true,
					recent: [{ id: "t", role: "user", speaker: "u", text, day: "", occurredAt: 0 }],
					candidates: [],
				},
				{
					decide: async () => ({
						directed_to_bot: { noul: direct, confidence: 1 },
						should_participate: { noul: 1 - direct, confidence: 1 },
						schedule_read: { noul: 0, confidence: 1 },
						thread: { choice: "new", confidence: 1 },
					}),
				},
			);
		expect((await classify("明日までに提出しなきゃ", 0)).mode).toBe("suggest");
		expect((await classify("18時に夕飯をリマインドして", 1)).mode).toBe("respond");
	});
	it("ignores all stickers including quoted and mentioned stickers", () => {
		const events = Array.from({ length: 50 }, (_, i) => ({
			type: "message",
			replyToken: "r",
			source: { type: "group", groupId: "g" },
			message: {
				type: "sticker",
				id: String(i),
				quotedMessageId: "bot",
				mention: { mentionees: [] },
			},
		}));
		expect(parseWebhook(JSON.stringify({ events }))).toEqual([]);
	});
	it("preserves text quote IDs without treating human quotes as mentions", () => {
		const events = [
			{
				type: "message",
				replyToken: "r",
				source: { type: "group", groupId: "g" },
				message: { type: "text", id: "1", text: "お願い", quotedMessageId: "bot" },
			},
		];
		expect(parseWebhook(JSON.stringify({ events }))?.[0]).toMatchObject({
			quotedMessageId: "bot",
			mentioned: false,
		});
	});
});
