import { expect, it } from "vitest";
import {
	decisionRequest,
	routeConversation,
} from "../../src/application/decisions/route-conversation";
import { exchange, input, message, result, yes } from "./decision-fixtures";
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
	const returning = { ...other, previous: "internal-thread" };
	const shared = decisionRequest(returning);
	expect(shared.questions.directed_to_bot.type).toBe("choice");
	expect(JSON.parse(shared.input).lastAnswer).toBeDefined();
	expect(JSON.parse(shared.input).replyToSelf).toBeUndefined();
	const followup = await routeConversation(returning, {
		decide: async () => ({
			...result,
			directed_to_bot: { choice: "assistant", noul: 1, confidence: 1 },
			relation: { choice: "continuation", confidence: 1 },
			intent: { choice: "remember", confidence: 1 },
		}),
	});
	expect(followup.mode).toBe("read");
	expect(followup.intent).toBeUndefined();
	expect(followup.answered).toBeUndefined();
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
		expect(route.intent).toBeUndefined();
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

it("corroborates a weak assistant choice only for the same person's delivered exchange", async () => {
	const previous = "internal-thread";
	const answer = {
		...message,
		id: "answer:visit",
		role: "assistant" as const,
		text: "入場は午後3時までです。",
	};
	const last = { ...message, id: "follow", text: "遅めでも大丈夫かな" };
	const current = { ...input, previous, recent: [message, answer, last] };
	const continuation = {
		...result,
		directed_to_bot: { choice: "assistant" as const, noul: 0.51, confidence: 0.51 },
		relation: { choice: "continuation", confidence: 0.71 },
		intent: { choice: "remember", confidence: 1 },
	};

	const delivered = { ...current, candidates: [{ id: previous, messages: [message, answer] }] };
	const tentative = {
		...continuation,
		thread: { choice: "t0", confidence: 0.68 },
		relation: { choice: "unclear", confidence: 0.42 },
	};
	const reply = await routeConversation(delivered, { decide: async () => tentative });
	expect(reply).toMatchObject({ mode: "read", approval: true, thread: previous, continued: true });
	expect(reply.intent).toBeUndefined();
	for (const patch of [
		{ directed_to_bot: { choice: "assistant" as const, noul: 0.01, confidence: 0.01 } },
		{ directed_to_bot: { choice: "assistant" as const, noul: 0.2, confidence: 0.2 } },
		{ directed_to_bot: { choice: "family" as const, noul: 0, confidence: 0.49 } },
		{ directed_to_bot: { choice: "unclear" as const, noul: 0, confidence: 0.55 } },
		{ relation: { choice: "independent", confidence: 0.5 } },
		{ thread: { choice: "t0", confidence: 0.59 } },
		{ thread: { choice: "ambiguous", confidence: 1 } },
	])
		expect(
			(await routeConversation(delivered, { decide: async () => ({ ...tentative, ...patch }) }))
				.mode,
		).toBe("observe");
	expect((await routeConversation(current, { decide: async () => tentative })).mode).toBe(
		"observe",
	);
	const route = await routeConversation(current, { decide: async () => continuation });
	expect(route).toMatchObject({ mode: "read", approval: true, thread: previous });
	const local = await routeConversation(current, {
		decide: async () => ({
			...continuation,
			external: { choice: "normal", confidence: 1 },
			evidence: { choice: "local", confidence: 1 },
		}),
	});
	expect(local).toMatchObject({ mode: "read", external: "local" });
	expect(local.need).toBeUndefined();
	expect(route.intent).toBeUndefined();
	expect(route.answered).toBeUndefined();
	for (const change of [
		{ directed_to_bot: { choice: "family" as const, noul: 0, confidence: 0.51 } },
		{ directed_to_bot: { choice: "unclear" as const, noul: 0, confidence: 0.51 } },
		{ directed_to_bot: { noul: 0.51, confidence: 0.51 } },
		{ relation: { choice: "independent", confidence: 1 } },
		{ relation: { choice: "continuation", confidence: 0.59 } },
		{ thread: { choice: "t0", confidence: 0.79 } },
		{ thread: { choice: "new", confidence: 1 } },
	])
		expect(
			(await routeConversation(current, { decide: async () => ({ ...continuation, ...change }) }))
				.mode,
		).toBe("observe");
	for (const change of [
		{ hasQuote: true },
		{ investigation: true },
		{ previous: "different" },
		{ candidates: [{ id: previous, messages: [message, answer], matchesTarget: false }] },
		{ recent: [message, answer, { ...last, speaker: "another" }] },
		{ recent: [message, { ...answer, id: "push:notice" }, last] },
		{ pending: { thread: previous, latest: true, text: "変更しますか？", improvement: false } },
	])
		expect(
			(await routeConversation({ ...current, ...change }, { decide: async () => continuation }))
				.mode,
		).toBe("observe");
});

it.each(["spending", "list_tasks"])(
	"grounds a weak follow-up in a verified %s result only when recipient, topic and source agree",
	async (kind) => {
		const context = {
			...input,
			previous: "internal-thread",
			previousSource: kind,
			recent: exchange(
				{ id: "answer:source", text: "集計しました" },
				{ id: "next", text: "どういう分け方がある？" },
			),
			candidates: [
				{
					id: "internal-thread",
					messages: [message],
					resume: { kind, purpose: "read", month: null, gap: null, goal: message },
				},
			],
		};
		const answers = {
			...result,
			directed_to_bot: yes,
			thread: { choice: "t0", confidence: 0.96 },
			relation: { choice: "continuation", confidence: 0.45 },
			intent: { choice: "other", confidence: 0.7 },
			evidence: { choice: "previous_result", confidence: 0.67 },
		};
		const route = await routeConversation(context, { decide: async () => answers });
		expect(route).toMatchObject({
			thread: context.previous,
			mode: "read",
			approval: true,
			tentative: true,
			need: kind === "spending" ? "resume_analysis" : kind,
		});
		if (kind === "list_tasks") {
			const switched = await routeConversation(
				{ ...context, recent: [{ ...message, speaker: "other" }, ...context.recent.slice(1)] },
				{
					decide: async () => ({
						...answers,
						directed_to_bot: { choice: "assistant", noul: 1, confidence: 1 },
						relation: { choice: "continuation", confidence: 0.67 },
						external: { choice: "normal", confidence: 0.95 },
					}),
				},
			);
			expect(switched).toMatchObject({ mode: "read", tentative: true, need: kind });
		}
		for (const intent of ["household", "memories"]) {
			const fresh = await routeConversation(context, {
				decide: async () => ({
					...answers,
					intent: { choice: intent, confidence: 0.98 },
					relation: { choice: "continuation", confidence: 0.67 },
					external: { choice: "normal", confidence: 0.95 },
				}),
			});
			expect(fresh.need).not.toBe(route.need);
			expect(fresh.intent).toBe(intent);
		}
		expect(
			(
				await routeConversation(
					{
						...context,
						recent: [
							...context.recent.slice(0, 2),
							{ ...message, id: "other", speaker: "someone" },
						],
					},
					{ decide: async () => answers },
				)
			).need,
		).not.toBe(route.need);
		for (const patch of [
			{
				relation: { choice: "continuation", confidence: 0.01 },
				evidence: { choice: "previous_result", confidence: 0.01 },
			},
			{ evidence: { choice: "previous_result", confidence: 0.59 } },
			{ thread: { choice: "t0", confidence: 0.77 } },
			{ relation: { choice: "independent", confidence: 0.9 } },
			{ evidence: { choice: "none", confidence: 0.77 } },
			{ thread: { choice: "ambiguous", confidence: 1 } },
			{ evidence: { choice: "list_reminders", confidence: 0.98 } },
		])
			expect(
				(await routeConversation(context, { decide: async () => ({ ...answers, ...patch }) })).need,
			).not.toBe(route.need);
		expect(
			(
				await routeConversation(
					{ ...context, previousSource: "list_reminders" },
					{ decide: async () => answers },
				)
			).need,
		).not.toBe(route.need);
	},
);

it("uses both verified replies in one discussion to recognize a returning participant", async () => {
	const recent = [
		message,
		{ ...message, id: "answer:first", role: "assistant" as const, text: "空いているのは夕方です" },
		{ ...message, id: "check", speaker: "another", text: "何時ごろ？" },
		{ ...message, id: "answer:second", role: "assistant" as const, text: "16時です" },
		{ ...message, id: "return", text: "そこを候補にしよう" },
	];
	const context = {
		...input,
		recent,
		candidates: [{ id: "shared", messages: recent.slice(1, -1) }],
	};
	const answers = {
		...result,
		thread: { choice: "t0", confidence: 0.92 },
		intent: { choice: "remember", confidence: 1 },
		directed_to_bot: { choice: "assistant" as const, noul: 1, confidence: 0.53 },
	};
	const route = await routeConversation(context, { decide: async () => answers });
	expect(route).toMatchObject({ mode: "read", thread: "shared", tentative: true });
	expect(route.intent).toBeUndefined();
	expect(route.answered).toBeUndefined();
	const pending = {
		text: "希望はありますか？",
		thread: "shared",
		latest: false,
		improvement: false,
	};
	const paused = { ...context, pending };
	expect(decisionRequest(paused).questions.directed_to_bot.type).toBe("choice");
	const followup = { ...answers, relation: { choice: "continuation", confidence: 0.95 } };
	for (const confidence of [0.53, 1]) {
		const next = await routeConversation(paused, {
			decide: async () => ({
				...followup,
				directed_to_bot: { ...answers.directed_to_bot, confidence },
			}),
		});
		expect(next).toMatchObject({ mode: "read", thread: "shared", tentative: true, approval: true });
		expect(next.intent).toBeUndefined();
		expect(next.answered).toBeUndefined();
		expect(next.continued).toBeUndefined();
	}
	const separate = await routeConversation(paused, {
		decide: async () => ({
			...followup,
			directed_to_bot: { ...answers.directed_to_bot, confidence: 1 },
			thread: { choice: "new", confidence: 1 },
			relation: { choice: "independent", confidence: 1 },
			intent: { choice: "once", confidence: 1 },
		}),
	});
	expect(separate).toMatchObject({ mode: "respond", intent: "once" });
	expect(separate.answered).toBeUndefined();
	expect(separate.thread).toBeUndefined();
	for (const patch of [
		{ improvement: true },
		{ target: true },
		{ latest: true },
		{ thread: "elsewhere" },
	]) {
		const held = { ...paused, pending: { ...pending, ...patch } };
		expect(decisionRequest(held).questions.directed_to_bot.type).toBe("noul");
		expect((await routeConversation(held, { decide: async () => followup })).mode).toBe("observe");
	}
	for (const patch of [
		{ relation: { choice: "continuation", confidence: 0.01 } },
		{ relation: { choice: "answer", confidence: 1 } },
		{ thread: { choice: "new", confidence: 1 } },
		{ directed_to_bot: { ...answers.directed_to_bot, choice: "family" as const } },
	]) {
		expect(
			(await routeConversation(paused, { decide: async () => ({ ...followup, ...patch }) })).mode,
		).toBe("observe");
	}
	for (const patch of [
		{ hasQuote: true },
		{ previous: "other" },
		{ recent: [{ ...message, speaker: "else" }, ...recent.slice(1)] },
		{ candidates: [{ id: "shared", messages: recent.slice(2, -1) }] },
	]) {
		expect(
			(await routeConversation({ ...context, ...patch }, { decide: async () => answers })).mode,
		).toBe("observe");
	}
	for (const choice of ["family", "unclear"] as const) {
		expect(
			(
				await routeConversation(context, {
					decide: async () => ({
						...answers,
						directed_to_bot: { ...answers.directed_to_bot, choice },
					}),
				})
			).mode,
		).toBe("observe");
	}
});

it("does not ask for an explicitly supplied month when only the prior topic is uncertain", async () => {
	const ctx = {
		...input,
		priorMonthly: true,
		previous: "internal-thread",
		previousSource: "spending",
		statedMonth: true,
		recent: exchange(
			{ id: "answer:previous", text: "前月の明細です" },
			{ id: "month", text: "ところで5月分の記録もある？" },
		),
	};
	const decisions = {
		...result,
		directed_to_bot: { noul: 1, choice: "assistant" as const, confidence: 0.85 },
		thread: { choice: "new", confidence: 0.53 },
		relation: { choice: "spending_detail", confidence: 0.39 },
		intent: { choice: "spending", confidence: 0.98 },
		evidence: { choice: "none", confidence: 0.6 },
	};
	const fresh = await routeConversation(ctx, { decide: async () => decisions });
	expect(fresh).toMatchObject({
		mode: "read",
		intent: "spending",
		approval: true,
		tentative: true,
	});
	expect(fresh.thread).toBeUndefined();
	expect(fresh.clarification).toBeUndefined();
	const noOtherSource = await routeConversation(ctx, {
		decide: async () => ({ ...decisions, evidence: { choice: "none", confidence: 0.96 } }),
	});
	expect(noOtherSource).toMatchObject({ mode: "read", intent: "spending", tentative: true });
	const conflict = await routeConversation(ctx, {
		decide: async () => ({ ...decisions, evidence: { choice: "list_tasks", confidence: 0.96 } }),
	});
	expect(conflict.asksTarget).toBe(true);
	for (const patch of [{ statedMonth: false }, { hasQuote: true }]) {
		const unresolved = await routeConversation(
			{ ...ctx, ...patch },
			{ decide: async () => decisions },
		);
		expect(unresolved.asksTarget).toBe(true);
	}
});

it("reads the supplied month independently of a weak thread match and preserves conflicting signals", async () => {
	const context = {
		...input,
		previous: "internal-thread",
		previousSource: "spending",
		priorMonthly: true,
		statedMonth: true,
		recent: exchange(
			{ id: "answer:old", text: "3月の収支です" },
			{ id: "period", text: "6月分のカードも届いたかな？" },
		),
	};
	const decision = {
		...result,
		directed_to_bot: { noul: 1, choice: "assistant" as const, confidence: 0.85 },
		thread: { choice: "t0", confidence: 0.53 },
		relation: { choice: "spending_detail", confidence: 0.39 },
		intent: { choice: "spending", confidence: 0.98 },
		evidence: { choice: "none", confidence: 0.6 },
	};
	for (const confidence of [0.6, 0.96]) {
		const fresh = await routeConversation(context, {
			decide: async () => ({ ...decision, evidence: { choice: "none", confidence } }),
		});
		expect(fresh).toMatchObject({
			mode: "read",
			intent: "spending",
			start: true,
			tentative: true,
			approval: true,
		});
		expect(fresh.thread).toBeUndefined();
		expect(fresh.clarification).toBeUndefined();
	}
	for (const patch of [
		{ thread: { choice: "ambiguous", confidence: 0.53 } },
		{ thread: { choice: "search", confidence: 0.53 } },
		{ evidence: { choice: "list_tasks", confidence: 0.96 } },
		{ needs_history: yes },
	]) {
		const mixed = await routeConversation(context, {
			decide: async () => ({ ...decision, ...patch }),
		});
		expect(mixed.asksTarget).toBe(true);
	}
	for (const patch of [{ statedMonth: false }, { hasQuote: true }]) {
		const unresolved = await routeConversation(
			{ ...context, ...patch },
			{ decide: async () => decision },
		);
		expect(unresolved.asksTarget).toBe(true);
	}
});
