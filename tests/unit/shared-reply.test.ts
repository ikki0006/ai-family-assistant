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
		if (route.mode === "observe") expect(route.intent).toBeUndefined();
		else expect(route).toMatchObject({ intent: "remember", approval: true, directed: true });
	}
	expect(
		decisionRequest({
			...other,
			pending: { latest: true, text: "どれ？", thread: "current", improvement: false },
		}).questions.directed_to_bot.type,
	).toBe("noul");
});

it("uses a delivered answer across a skipped message for recipient choice only", async () => {
	const first = { ...message, text: "持ち物は足りてる？" };
	const reply = {
		...message,
		id: "answer:bag",
		role: "assistant" as const,
		text: "手袋は一組です。",
	};
	const skipped = { ...message, id: "second", text: "予備もあるよ" };
	const last = { ...message, id: "third", text: "買い足す必要あるかな" };
	const recent = [first, reply, skipped, last];
	const setup = { ...input, recent };
	const request = decisionRequest(setup);
	expect(request.questions.directed_to_bot.type).toBe("choice");
	const context = JSON.parse(request.input);
	expect(context.lastAnswer).toBe(1);
	expect(context.replyToSelf).toBeUndefined();
	for (const [choice, confidence, mode] of [
		["assistant", 0.95, "read"],
		["family", 1, "observe"],
		["unclear", 1, "observe"],
		["assistant", 0.59, "observe"],
	] as const) {
		const route = await routeConversation(setup, {
			decide: async () => ({
				...result,
				directed_to_bot: { choice, confidence, noul: 1 },
				intent: { choice: "remember", confidence: 1 },
			}),
		});
		expect(route.mode).toBe(mode);
		expect(route.answered).toBeUndefined();
		if (route.mode === "observe") expect(route.intent).toBeUndefined();
		else expect(route).toMatchObject({ intent: "remember", approval: true, directed: true });
	}
	for (const between of [
		{ ...skipped, speaker: "other" },
		{ ...skipped, speaker: "unknown" },
		{ ...skipped, id: "postback:1" },
	]) {
		const unlinked = decisionRequest({ ...input, recent: [first, reply, between, last] });
		expect(JSON.parse(unlinked.input).lastAnswer).toBeUndefined();
		expect(unlinked.questions.directed_to_bot.type).toBe("noul");
	}
});

it("keeps weak exceptions local and does not interpret missing policy as authorization", async () => {
	const route = (choice: string, confidence: number) =>
		routeConversation(
			{ ...input, passive: false },
			{ decide: async () => ({ ...result, external: { choice, confidence } }) },
		);
	expect((await route("named", 0.89)).external).toBe("local");
	expect((await route("named", 0.95)).external).toBe("named");
	expect((await route("unknown", 1)).external).toBe("unknown");
	expect(
		(await routeConversation({ ...input, passive: false }, { decide: async () => result }))
			.external,
	).toBeUndefined();
});

it("keeps a shared reply separate from an older question, even if the speaker has changed", async () => {
	const current = {
		...input,
		pending: { latest: false, thread: "earlier", text: "確定しますか？", improvement: false },
		recent: [
			message,
			{ ...message, id: "answer:shared", role: "assistant" as const, text: "候補は2つです。" },
			{ ...message, id: "next", speaker: "visitor", text: "後の案を詳しく見たいな" },
		],
	};
	expect(decisionRequest(current).questions.directed_to_bot.type).toBe("choice");
	for (const choice of ["assistant", "family", "unclear"] as const) {
		const route = await routeConversation(current, {
			decide: async () => ({
				...result,
				directed_to_bot: { choice, noul: 1, confidence: 1 },
				relation: { choice: "answer", confidence: 1 },
			}),
		});
		expect(route.mode).toBe(choice === "assistant" ? "read" : "observe");
		expect(route.answered).toBeUndefined();
		expect(route.thread).not.toBe("earlier");
	}
});
