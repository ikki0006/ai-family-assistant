import { expect, it } from "vitest";
import {
	decisionRequest,
	routeConversation,
} from "../../src/application/decisions/route-conversation";
import { input, message, result } from "./decision-fixtures";
it("treats a question from another family member as a shared read without inheriting approval", async () => {
	const other = {
		...input,
		recent: [
			message,
			{ ...message, id: "answer:visit", role: "assistant" as const, text: "鳥の展示は14時です。" },
			{ ...message, id: "new", speaker: "visitor", text: "さっき私に答えた時間とどれくらい違う？" },
		],
	};
	const independent = await routeConversation(
		{
			...other,
			recent: [
				...other.recent.slice(0, 2),
				{
					...message,
					id: "other",
					speaker: "visitor",
					text: "明日の9時に図書館の本を返すよう通知して",
				},
			],
		},
		{
			decide: async () => ({
				...result,
				directed_to_bot: { choice: "assistant", noul: 1, confidence: 1 },
				thread: { choice: "new", confidence: 1 },
				intent: { choice: "once", confidence: 1 },
			}),
		},
	);
	expect(independent).toMatchObject({ mode: "respond", intent: "once" });
	expect(independent.answered).toBeUndefined();
	const request = decisionRequest(other);
	expect(request.questions.directed_to_bot.type).toBe("choice");
	expect(JSON.parse(request.input).replyToSelf).toBeUndefined();
	for (const choice of ["assistant", "family", "unclear"] as const) {
		const route = await routeConversation(other, {
			decide: async () => ({
				...result,
				directed_to_bot: { choice, noul: Number(choice === "assistant"), confidence: 1 },
				intent: { choice: "remember", confidence: 1 },
			}),
		});
		expect(route.mode).toBe(choice === "assistant" ? "read" : "observe");
		expect(route.answered).toBeUndefined();
		expect(route.intent).toBeUndefined();
	}
	expect(
		decisionRequest({
			...other,
			pending: { latest: true, text: "どれ？", thread: "current", improvement: false },
		}).questions.directed_to_bot.type,
	).toBe("noul");
});
