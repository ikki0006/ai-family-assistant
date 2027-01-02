import { expect, it, vi } from "vitest";
import { resolveContext } from "../../src/application/context/resolve-context";
import {
	decisionRequest,
	routeConversation,
} from "../../src/application/decisions/route-conversation";
import { assistantConfig } from "../../src/application/prompts/assistant-config";
import { createDecisionEngine } from "../../src/infrastructure/ai/gemini-decisions";
import { createGeminiTextGenerator } from "../../src/infrastructure/ai/gemini-text-generator";
import { exchange, input, message, no, result, yes } from "./decision-fixtures";
function binding() {
	const run = vi.fn();
	return { run, ai: { gateway: () => ({ run }) } as unknown as Ai };
}
it("scores independent questions once via Gateway without sending internal identifiers", async () => {
	const { run, ai } = binding();
	run.mockResolvedValue(Response.json({ answers: result }));
	expect(await routeConversation(input, createDecisionEngine(ai, "test"))).toEqual({
		mode: "observe",
		thread: "internal-thread",
	});
	expect(run).toHaveBeenCalledTimes(1);
	expect(run.mock.calls[0]?.[0]).toMatchObject({
		provider: "google-ai-studio",
		endpoint: "v1beta/decisions",
		query: {
			model: "gemini-decision-2",
			questions: {
				thread: { type: "choice", criteria: { t0: expect.any(String) } },
				directed_to_bot: { type: "noul" },
				improvement_request: { type: "noul" },
			},
		},
	});
	expect(JSON.stringify(run.mock.calls)).not.toMatch(/line-id|private-user|internal-thread/);
	expect(run.mock.calls[0]?.[1].gateway).toMatchObject({
		id: "test",
		collectLog: false,
		skipCache: true,
	});
});
it("distinguishes direct and ambiguous requests and rejects untrusted thread IDs", async () => {
	const decide = vi.fn().mockResolvedValue({
		...result,
		directed_to_bot: yes,
		thread: { choice: "internal-thread", confidence: 1 },
	});
	expect(await routeConversation(input, { decide })).toEqual({ mode: "respond", directed: true });
	decide.mockResolvedValue({ ...result, directed_to_bot: { noul: 0.94, confidence: 1 } });
	expect(await routeConversation(input, { decide })).toEqual({
		mode: "read",
		directed: true,
		approval: true,
		thread: "internal-thread",
	});
	decide.mockResolvedValue({ ...result, directed_to_bot: { noul: 0.95, confidence: 0.9 } });
	expect(await routeConversation(input, { decide })).toMatchObject({ mode: "respond" });
	decide.mockResolvedValue({ ...result, directed_to_bot: yes, schedule_read: yes });
	expect(await routeConversation(input, { decide })).toMatchObject({ mode: "read" });
	decide.mockResolvedValue({
		...result,
		should_participate: yes,
		thread: { choice: "t0", confidence: 0.3 },
	});
	expect(await routeConversation(input, { decide })).toEqual({ mode: "suggest" });
	decide.mockResolvedValue({
		...result,
		directed_to_bot: { noul: 0.99, confidence: 0.1 },
		thread: { choice: "new", confidence: 0.99 },
	});
	expect(await routeConversation(input, { decide })).toEqual({ mode: "observe", start: true });
});
it("uses the same recipient rules for family finance and schedule reads", async () => {
	const intent = { choice: "spending", confidence: 0.98 };
	const answers = { ...result, intent, directed_to_bot: yes };
	const decide = vi.fn().mockResolvedValue(answers);
	expect(await routeConversation(input, { decide })).toMatchObject({
		mode: "read",
		intent: "spending",
	});
	for (const directed_to_bot of [no, { noul: 0.8, confidence: 1 }, yes]) {
		decide.mockResolvedValue({ ...answers, directed_to_bot });
		const { intent: finance, ...route } = await routeConversation(input, { decide });
		if (directed_to_bot === no) expect(route.mode).toBe("observe");
		decide.mockResolvedValue({ ...result, directed_to_bot, schedule_read: yes });
		expect(route).toEqual(await routeConversation(input, { decide }));
		expect(finance).toBe(route.mode === "read" ? "spending" : undefined);
	}
	for (const override of [
		{ improvement_request: yes },
		{ schedule_read: yes },
		{ intent: { ...intent, confidence: 0.3 } },
		{ intent: { ...intent, choice: "other" } },
		{ intent: { ...intent, choice: "save" } },
	]) {
		decide.mockResolvedValue({ ...answers, ...override });
		expect((await routeConversation(input, { decide })).intent).toBeUndefined();
	}
	decide.mockResolvedValue(answers);
	const reroute = await resolveContext(
		input,
		{ mode: "respond", lookup: true },
		{ decide },
		{ generate: async () => "天気" },
		async () => input.candidates,
	);
	expect(reroute.intent).toBeUndefined();
});
it("follows explicit anchors without asking a model and isolates fallback turns", async () => {
	const decide = vi.fn();
	expect(
		await routeConversation(
			{ ...input, recent: [{ ...message, id: "postback:1" }], passive: false, quotedThread: "q" },
			{ decide },
		),
	).toEqual({ mode: "respond", thread: "q" });
	expect(decide).not.toHaveBeenCalled();
	decide.mockResolvedValue({ ...result, intent: { choice: "remember", confidence: 1 } });
	expect(
		await routeConversation({ ...input, passive: false, quotedThread: "q" }, { decide }),
	).toEqual({ thread: "q", mode: "respond", intent: "remember" });
	expect(await routeConversation(input, undefined)).toEqual({ mode: "observe" });
	expect(await routeConversation({ ...input, passive: false }, undefined)).toEqual({
		mode: "respond",
	});
});
it.each([429, 500, 200])(
	"rejects bad Decisions replies without leaking the response (%i)",
	async (status) => {
		const { run, ai } = binding();
		run.mockResolvedValue(
			Response.json(
				{ answers: { ...result, thread: { choice: "private", confidence: 2 } } },
				{ status },
			),
		);
		await expect(createDecisionEngine(ai, "test").decide(decisionRequest(input))).rejects.toThrow(
			/usage limit|routing unavailable/,
		);
		expect(run).toHaveBeenCalledTimes(1);
	},
);
const call = {
	functionCall: { name: "list_tasks", args: {}, id: "a" },
	thoughtSignature: "opaque",
};
const reply = (parts: unknown[]) =>
	Response.json({ candidates: [{ finishReason: "STOP", content: { role: "model", parts } }] });
const request = { system: "test", messages: [{ role: "user" as const, content: "test" }] };
it("runs a single read round, replays the intact model turn and disables further tools", async () => {
	const { run, ai } = binding();
	const read = vi.fn(async () => "架空の予定");
	run.mockResolvedValueOnce(reply([call])).mockResolvedValueOnce(reply([{ text: "結果" }]));
	expect(
		await createGeminiTextGenerator(ai, "test", undefined, 10000, [
			{ name: "list_tasks", description: "確認", read },
		]).generate(request),
	).toBe("結果");
	expect(read).toHaveBeenCalledOnce();
	expect(run.mock.calls[1]?.[0].query.tools).toBeUndefined();
	expect(run.mock.calls[1]?.[0].query.contents.slice(1)).toEqual([
		{ role: "model", parts: [call] },
		{
			role: "user",
			parts: [
				{ functionResponse: { id: "a", name: "list_tasks", response: { output: "架空の予定" } } },
			],
		},
	]);
});
it.each(["change_task", "list_tasks", "unexpected"])(
	"validates the entire batch before any read (%s)",
	async (name) => {
		const { run, ai } = binding();
		const read = vi.fn();
		run.mockResolvedValue(
			reply([
				call,
				{ functionCall: { name, args: name === "unexpected" ? { actor: "fake" } : {} } },
			]),
		);
		await expect(
			createGeminiTextGenerator(ai, "test", undefined, 10000, [
				{ name: "list_tasks", description: "確認", read },
			]).generate(request),
		).rejects.toThrow("Gemini generation failed");
		expect(read).not.toHaveBeenCalled();
	},
);
it("routes a confident schedule query to the read tools even with an explicit mention", async () => {
	const decide = vi.fn().mockResolvedValue({ ...result, schedule_read: yes });
	expect(await routeConversation({ ...input, passive: false }, { decide })).toEqual({
		mode: "read",
		thread: "internal-thread",
	});
});
it("stops further model turns after a single tool round", async () => {
	const { run, ai } = binding();
	const read = vi.fn(async () => "fixture");
	run.mockResolvedValueOnce(reply([call])).mockResolvedValueOnce(reply([call]));
	await expect(
		createGeminiTextGenerator(ai, "test", undefined, 10000, [
			{ name: "list_tasks", description: "確認", read },
		]).generate(request),
	).rejects.toThrow("Gemini generation failed");
	expect(run).toHaveBeenCalledTimes(2);
	expect(read).toHaveBeenCalledOnce();
});

it("uses only the configured names for routing", () => {
	const { name, aliases } = assistantConfig;
	expect(JSON.parse(decisionRequest(input).input).assistant).toEqual({ name, aliases });
});

it("stops pre-routing retrieval after three distinct attempts or a repeated term", async () => {
	const generate = vi
		.fn()
		.mockResolvedValueOnce("星\n雲\n月\n空")
		.mockResolvedValueOnce("Moon\nＭＯＯＮ")
		.mockResolvedValue("長".repeat(61));
	const find = vi.fn(() => []);
	const batch = vi.fn(async (queries: string[]) => queries.flatMap(find));
	const decide = vi.fn();
	const initial = { mode: "respond" as const, lookup: true };
	const first = await resolveContext(input, initial, { decide }, { generate }, batch);
	expect(first.rounds).toBe(3);
	expect(find).toHaveBeenCalledTimes(3);
	expect(batch).toHaveBeenCalledExactlyOnceWith(["星", "雲", "月"]);
	const again = await resolveContext(input, initial, { decide }, { generate }, batch);
	expect(again.rounds).toBe(1);
	expect(find).toHaveBeenCalledTimes(4);
	expect(batch).toHaveBeenLastCalledWith(["moon"]);
	await resolveContext(input, initial, { decide }, { generate }, batch);
	expect(batch).toHaveBeenCalledTimes(2);
	expect(generate).toHaveBeenCalledTimes(3);
	expect(decide).not.toHaveBeenCalled();
});
it("reroutes at most once even when Decisions asks for more history", async () => {
	const generate = vi.fn().mockResolvedValue("星\n月\n雲");
	const decide = vi.fn().mockResolvedValue({ ...result, needs_history: yes });
	const found = await resolveContext(
		input,
		{ mode: "read", lookup: true, intent: "spending" },
		{ decide },
		{ generate },
		async () => input.candidates,
	);
	expect(found).toMatchObject({
		mode: "read",
		intent: "spending",
		thread: "internal-thread",
		lookup: true,
	});
	expect(decide).toHaveBeenCalledOnce();
	expect(generate).toHaveBeenCalledOnce();
});
it("requires approval for a suggestion even if the speaker is clearly addressing the bot", async () => {
	const decide = vi
		.fn()
		.mockResolvedValue({ ...result, directed_to_bot: yes, should_participate: yes });
	expect(await routeConversation(input, { decide })).toMatchObject({
		mode: "respond",
		approval: true,
	});
});

it("discards a tentative thread when the originals show a new topic", async () => {
	const decide = vi.fn().mockResolvedValue({ ...result, thread: { choice: "new", confidence: 1 } });
	const resolved = await resolveContext(
		input,
		{ mode: "respond", lookup: true, thread: "internal-thread" },
		{ decide },
		{ generate: async () => "天文台" },
		async () => input.candidates,
	);
	expect(resolved.thread).toBeUndefined();
	expect(resolved.rounds).toBe(1);
});

it("offers only the verified optional reply, never sends its token or restores it from a lookup", async () => {
	const current = { ...input, declinable: { thread: "private-topic", button: "qr:internal-only" } };
	const proposal = {
		...result,
		directed_to_bot: yes,
		intent: { choice: "other", confidence: 1 },
		relation: { choice: "dismiss_suggestion", confidence: 1 },
	};
	const decide = vi.fn().mockResolvedValue(proposal);
	expect((await routeConversation(current, { decide })).declineButton).toBe("qr:internal-only");
	expect(JSON.stringify(decide.mock.calls)).not.toMatch(/private-topic|internal-only/);
	const resolved = await resolveContext(
		current,
		{ mode: "read", lookup: true },
		{ decide },
		{ generate: async () => "確認" },
		async () => input.candidates,
	);
	expect(resolved.declineButton).toBeUndefined();
	expect(decide.mock.calls.at(-1)?.[0].questions.relation).toBeUndefined();
	for (const conflict of [
		{ schedule_read: yes },
		{ improvement_request: yes },
		{ intent: { choice: "once", confidence: 1 } },
		{ relation: { choice: "dismiss_suggestion", confidence: 0.7 } },
	]) {
		decide.mockResolvedValue({ ...proposal, ...conflict });
		expect((await routeConversation(current, { decide })).declineButton).toBeUndefined();
	}
});

it("routes feedback only when the recipient is clear and preserves intent across lookup", async () => {
	const decide = vi.fn();
	const feedback = { ...result, directed_to_bot: yes, improvement_request: yes };
	decide.mockResolvedValue(feedback);
	expect(await routeConversation(input, { decide })).toMatchObject({
		mode: "respond",
		improvement: "consult",
	});
	const resolved = await resolveContext(
		input,
		{ mode: "respond", lookup: true },
		{ decide },
		{ generate: async () => "表示" },
		async () => input.candidates,
	);
	expect(resolved.improvement).toBeUndefined();
	decide.mockResolvedValue({ ...feedback, improvement_request: { noul: 0.75, confidence: 0.9 } });
	expect(await routeConversation(input, { decide })).toMatchObject({ improvement: "ask" });
	for (const other of [
		{ directed_to_bot: no },
		{ directed_to_bot: { noul: 0.8, confidence: 1 } },
		{ should_participate: yes },
		{ schedule_read: yes },
		{ improvement_request: { noul: 1, confidence: 0.1 } },
	]) {
		decide.mockResolvedValue({ ...feedback, ...other });
		expect((await routeConversation(input, { decide })).improvement).toBeUndefined();
	}
});

import { reviewMonth } from "../../src/application/balances/review-month";
it("keeps an addressed card correction on the original month", async () => {
	const ctx = {
		at: Date.parse("2030-01-01"),
		resolvedMonth: reviewMonth("１１月の使い道は", { at: Date.parse("2029-12-31") }),
	};
	expect(reviewMonth("明細入れたよね", ctx)).toBe("2029-11");
	expect(reviewMonth("今月", ctx)).toBe("2030-01");
	expect(reviewMonth("11月と12月", ctx)).toBeNull();
	const decide = vi.fn().mockResolvedValue({
		...result,
		intent: { choice: "spending", confidence: 1 },
		relation: { choice: "answer", confidence: 1 },
		directed_to_bot: yes,
	});
	expect(
		await routeConversation(
			{ ...input, pending: { thread: "a", text: "どの支出？", improvement: false } },
			{ decide },
		),
	).toMatchObject({ mode: "read", intent: "spending", thread: "a" });
});

it("redacts URL values from the latest request as well as context", () => {
	const recent = [{ ...message, text: "確認して https://example.com/?code=secret" }];
	expect(decisionRequest({ ...input, recent }).input).not.toContain("secret");
});

it("keeps an investigation quote separate from collection follow-ups on a combined agenda", async () => {
	const mixed = {
		...input,
		passive: false,
		previous: "notice",
		quotedThread: "notice",
		investigation: true,
	};
	const intent = { choice: "investigate", confidence: 1 };
	const decide = vi
		.fn()
		.mockResolvedValue({ ...result, intent, relation: { choice: "continuation", confidence: 1 } });
	expect(await routeConversation(mixed, { decide })).toMatchObject({
		improvement: "investigate",
		continued: true,
		thread: "notice",
	});
	decide.mockResolvedValue({
		...result,
		intent,
		relation: { choice: "collection", confidence: 1 },
	});
	const followup = await routeConversation(mixed, { decide });
	expect(followup.collection).toBe(true);
	expect(followup.improvement).toBeUndefined();
});

// Old placeholders in retained conversations are not evidence of a successful lookup.
const monthlyHistory =
	"家族の資産を照会しました。月次集計の内訳は対象月の資産データを再照会してください。";
it("only infers the spending tool for a recent, unambiguous request to dig deeper", async () => {
	const reply = { ...message, role: "assistant" as const, id: "reply", text: monthlyHistory };
	const next = { ...message, id: "follow", text: "もう一歩掘り下げられる？" };
	const current = {
		...input,
		previous: "internal-thread",
		priorMonthly: true,
		recent: [message, reply, next],
	};
	expect(
		JSON.parse(decisionRequest({ ...current, priorMonthly: false }).input).monthlyReview,
	).toBeUndefined();
	const answers = {
		...result,
		directed_to_bot: yes,
		intent: { choice: "other", confidence: 1 },
		relation: { choice: "spending_detail", confidence: 1 },
	};
	const decide = vi.fn().mockResolvedValue(answers);
	expect(await routeConversation(current, { decide })).toMatchObject({
		intent: "spending",
		continued: true,
	});
	expect(JSON.parse(decisionRequest(current).input).monthlyReview).toBe(true);
	expect(
		JSON.parse(
			decisionRequest({
				...current,
				recent: [message, reply, { ...next, speaker: "someone-else" }],
			}).input,
		).monthlyReview,
	).toBeUndefined();
	const pending = {
		thread: current.previous,
		text: "明細はありますか？",
		improvement: false,
		latest: true,
	};
	decide.mockResolvedValueOnce({ ...answers, directed_to_bot: { noul: 0.8, confidence: 1 } });
	const ambiguous = await routeConversation(current, { decide });
	expect(ambiguous.thread).toBe(current.previous);
	expect(ambiguous.clarification).toBeUndefined();
	expect(ambiguous).toMatchObject({
		mode: "read",
		approval: true,
		intent: "spending",
		spendingDetail: true,
	});
	decide.mockResolvedValueOnce({ ...answers, relation: { choice: "history", confidence: 1 } });
	expect(await routeConversation(current, { decide })).toMatchObject({
		mode: "read",
		spendingDetail: true,
	});
	for (const choice of ["history", "answer", "continuation"]) {
		const relation = { choice, confidence: 1 };
		decide.mockResolvedValueOnce({
			...answers,
			relation,
			intent: { choice: "spending", confidence: 1 },
		});
		expect(await routeConversation({ ...current, pending }, { decide })).toMatchObject({
			mode: "read",
			intent: "spending",
			spendingDetail: true,
			answered: true,
		});
		decide.mockResolvedValueOnce({ ...answers, relation });
		const planned = await routeConversation({ ...current, pending }, { decide });
		expect(planned).toMatchObject({
			mode: choice === "history" ? "read" : "respond",
			spendingDetail: true,
			answered: true,
		});
		expect(planned.intent).toBeUndefined();
	}
	decide.mockResolvedValueOnce({ ...answers, relation: { choice: "unclear", confidence: 1 } });
	expect((await routeConversation({ ...current, pending }, { decide })).clarification).toContain(
		"再送は不要",
	);
	for (const change of [{ latest: false }, { thread: "another" }, { improvement: true }]) {
		const held = await routeConversation(
			{ ...current, priorMonthly: true, pending: { ...pending, ...change } },
			{ decide },
		);
		expect(held.intent).toBeUndefined();
		expect(held.answered).toBeUndefined();
	}
	for (const elapsed of [300001, 51 * 60000, 86400000]) {
		expect(
			(
				await routeConversation(
					{
						...current,
						recent: [message, reply, { ...next, occurredAt: next.occurredAt + elapsed }],
					},
					{ decide },
				)
			).intent,
		).toBe("spending");
	}
	for (const change of [{ speaker: "sibling" }, { occurredAt: next.occurredAt - 1 }]) {
		expect(
			(
				await routeConversation(
					{ ...current, recent: [message, reply, { ...next, ...change }] },
					{ decide },
				)
			).intent,
		).toBeUndefined();
	}
	for (const change of [
		{ schedule_read: yes },
		{ improvement_request: yes },
		{ directed_to_bot: no },
		{ relation: { choice: "spending_detail", confidence: 0.8 } },
		{ intent: { choice: "other", confidence: 0.4 } },
	]) {
		decide.mockResolvedValueOnce({ ...answers, ...change });
		expect((await routeConversation(current, { decide })).intent).toBeUndefined();
	}
	for (const variant of [
		{ ...current, recent: [message, reply, { ...next, speaker: "sibling" }] },
		current,
	]) {
		decide.mockResolvedValueOnce({
			...answers,
			intent: { choice: "spending", confidence: 1 },
			relation: { choice: "spending_detail", confidence: variant === current ? 0.7 : 1 },
		});
		expect((await routeConversation(variant, { decide })).clarification).toContain("どの月");
	}
	expect((await routeConversation(current, undefined)).mode).toBe("observe");
});

it("scores a correction in the same request without changing intent or granting approval", async () => {
	const reply = {
		...message,
		id: "answer:fixture",
		role: "assistant" as const,
		text: "自分で調べてください",
	};
	const latest = { ...message, id: "follow", text: "そっちで確認できない？" };
	const turn = { ...input, passive: false, recent: [message, reply, latest] };
	const { ai, run } = binding();
	const engine = createDecisionEngine(ai, "test");
	const route = async (quality: unknown, data = turn) => {
		run.mockResolvedValueOnce(Response.json({ answers: { ...result, reply_quality: quality } }));
		return routeConversation(data, engine);
	};
	const quality = { choice: "initiative", confidence: 0.99 };
	const normal = await route({ choice: "none", confidence: 1 });
	expect(normal).toEqual({ mode: "respond", thread: "internal-thread" });
	expect(await route(quality)).toEqual({ ...normal, replyGap: "initiative" });
	expect(run).toHaveBeenCalledTimes(2);
	expect(decisionRequest(turn).questions.reply_quality).toBeDefined();
	expect(decisionRequest({ ...turn, hasQuote: true }).questions.reply_quality).toBeUndefined();
	expect(await route({ ...quality, confidence: 0.7 })).toEqual(normal);
	expect(await route({ choice: "consult", confidence: 2 })).toEqual(normal);
	const other = { ...turn, recent: [message, reply, { ...latest, speaker: "someone else" }] };
	expect(await route(quality, other)).toEqual(normal);
	expect(decisionRequest(other).questions.reply_quality).toBeUndefined();
	expect(
		decisionRequest({ ...turn, pending: { text: "?", improvement: true, thread: "t" } }).questions
			.reply_quality,
	).toBeUndefined();
	expect(
		decisionRequest({ ...turn, recent: [message, reply, { ...latest, occurredAt: 400000 }] })
			.questions.reply_quality,
	).toBeDefined();
	expect((await route(quality, { ...turn, passive: true })).replyGap).toBeUndefined();
});

import { conversationLog } from "../../src/infrastructure/observability/diagnostics";
it("shares two retries across Decisions and generation without rerunning a tool", async () => {
	vi.useFakeTimers();
	try {
		const { ai, run } = binding();
		const read = vi.fn(async () => "予定なし");
		const log = conversationLog(Date.now());
		run
			.mockResolvedValueOnce(new Response(null, { status: 429, headers: { "Retry-After": "2" } }))
			.mockResolvedValueOnce(Response.json({ answers: result }))
			.mockResolvedValueOnce(reply([call]))
			.mockResolvedValueOnce(new Response(null, { status: 503 }))
			.mockResolvedValueOnce(reply([{ text: "予定なし" }]))
			.mockResolvedValueOnce(new Response(null, { status: 429 }));
		const routing = createDecisionEngine(ai, "test", log).decide(decisionRequest(input));
		await vi.advanceTimersByTimeAsync(1999);
		expect(run).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(1);
		expect(await routing).toMatchObject(result);
		const generator = createGeminiTextGenerator(ai, "test", log, 10000, [
			{ name: "list_tasks", description: "予定", read },
		]);
		const answer = generator.generate(request);
		await vi.advanceTimersByTimeAsync(2999);
		expect(run).toHaveBeenCalledTimes(4);
		await vi.advanceTimersByTimeAsync(1);
		expect(await answer).toBe("予定なし");
		expect(read).toHaveBeenCalledOnce();
		expect(run.mock.calls[4]?.[0]).toEqual(run.mock.calls[3]?.[0]);
		await expect(generator.generate(request)).rejects.toThrow("AI usage limit reached");
		expect(run).toHaveBeenCalledTimes(6);
		expect(log.usage).toMatchObject({ calls: 6, retries: 2, recovered: 2 });
	} finally {
		vi.useRealTimers();
	}
});
it.each([402, 429, 502, 503, 504])("never extends a reply deadline for HTTP %i", async (status) => {
	const { ai, run } = binding();
	const log = conversationLog(Date.now() - 44900);
	run.mockResolvedValueOnce(new Response(null, { status }));
	await expect(
		createDecisionEngine(ai, "test", log).decide(decisionRequest(input)),
	).rejects.toThrow();
	expect(run).toHaveBeenCalledOnce();
	expect(log.usage.retries).toBe(0);
});

it("respects a long Retry-After date, 402, and ambiguous transport failure without replay", async () => {
	const { ai, run } = binding();
	const log = conversationLog(Date.now());
	run
		.mockResolvedValueOnce(
			new Response(null, {
				status: 429,
				headers: { "Retry-After": new Date(Date.now() + 90000).toUTCString() },
			}),
		)
		.mockResolvedValueOnce(new Response(null, { status: 402 }))
		.mockRejectedValueOnce(new Error("timeout"));
	const decide = () => createDecisionEngine(ai, "test", log).decide(decisionRequest(input));
	await expect(decide()).rejects.toMatchObject({ status: 429 });
	await expect(decide()).rejects.toMatchObject({ status: 402 });
	await expect(decide()).rejects.toThrow("routing unavailable");
	expect(run).toHaveBeenCalledTimes(3);
	expect(log.usage.retries).toBe(0);
});

it("shares the twenty preceding turns with lookup and bounds overlapping long candidates", async () => {
	const recent = Array.from({ length: 22 }, (_, i) => ({
		...message,
		id: `id${i}`,
		text: `題${i}番${"詳".repeat(600)}`,
	}));
	const candidates = Array.from({ length: 12 }, (_, i) => ({
		id: `topic${i}`,
		summary: "要".repeat(300),
		messages: recent.slice(-4, -1),
	}));
	const data = { ...input, recent, candidates };
	const json = decisionRequest(data).input;
	const parsed = JSON.parse(json);
	expect(new TextEncoder().encode(json).length).toBeLessThanOrEqual(32000);
	expect(parsed.recent).toHaveLength(20);
	expect(parsed.recent[0].text).toContain("題1番");
	expect(parsed.latest.text).toContain("題21番");
	expect(parsed.threads[0].history[0]).toEqual({ ref: 17 });
	expect(json).not.toContain("private-user");
	const generate = vi.fn().mockResolvedValue("題");
	await resolveContext(
		data,
		{ mode: "read", lookup: true },
		{ decide: vi.fn() },
		{ generate },
		async () => [],
	);
	expect(JSON.parse(generate.mock.calls[0]?.[0].messages[0].content).recent).toHaveLength(20);
});

it.each(["家計", "予定", "通知", "資料", "おしごと"])(
	"keeps the selected %s topic across elapsed times and candidate permutations",
	async (title) => {
		const task = { id: "wanted", title, messages: [message] };
		const other = { id: "other", title: "別の相談", messages: [] };
		const decide = vi.fn(async ({ input }: { input: string }) => {
			const item = JSON.parse(input).threads.find((t: { title: string }) => t.title === title);
			return { ...result, directed_to_bot: yes, thread: { choice: item.key, confidence: 1 } };
		});
		for (const delay of [10000, 51 * 60000, 86400000]) {
			for (const candidates of [
				[task, other],
				[other, task],
			]) {
				const recent = [
					message,
					{
						...message,
						id: "latest",
						text: `${title}の続き`,
						occurredAt: message.occurredAt + delay,
					},
				];
				const route = await routeConversation({ ...input, recent, candidates }, { decide });
				expect(route).toMatchObject({ mode: "respond", directed: true, thread: "wanted" });
				expect(route.replyGap).toBeUndefined();
			}
		}
		expect(decide).toHaveBeenCalledTimes(6);
	},
);
it.each([0, 19, 20, 21])("separates the current request from %i preceding utterances", (count) => {
	const recent = Array.from({ length: count + 1 }, (_, i) => ({
		...message,
		id: String(i),
		text: `発言${i}件目`,
	}));
	const parsed = JSON.parse(decisionRequest({ ...input, recent }).input);
	expect(parsed.recent).toHaveLength(Math.min(count, 20));
	expect(parsed.latest.text).toBe(`発言${count}件目`);
	expect(JSON.stringify(parsed.recent)).not.toContain(parsed.latest.text);
});

it("anchors advice in the last delivered answer only with compatible Decisions", async () => {
	const reply = {
		...message,
		id: "answer:1",
		role: "assistant" as const,
		text: `${"架空".repeat(220)}週末は雨の予報です。${"参考".repeat(180)}`,
	};
	const next = { ...message, id: "next", text: "それならどっちがおすすめ？" };
	const current = {
		...input,
		previous: "internal-thread",
		recent: [
			...Array.from({ length: 18 }, (_, i) => ({
				...message,
				id: String(i),
				text: "話題".repeat(260),
			})),
			message,
			reply,
			next,
		],
	};
	const context = JSON.parse(decisionRequest(current).input);
	expect(context.recent).toHaveLength(20);
	expect(context.recent.at(-1).text).toContain("雨の予報");
	const answers = {
		...result,
		directed_to_bot: yes,
		intent: { choice: "other", confidence: 1 },
		relation: { choice: "advice", confidence: 1 },
	};
	const decide = vi.fn().mockResolvedValue(answers);
	expect(await routeConversation(current, { decide })).toMatchObject({
		mode: "read",
		thread: current.previous,
		advice: true,
		continued: true,
	});
	for (const change of [
		{ directed_to_bot: no },
		{ intent: { choice: "spending", confidence: 1 } },
		{ relation: { choice: "advice", confidence: 0.7 } },
		{ needs_history: yes },
		{ improvement_request: yes },
		{ schedule_read: yes },
		{ thread: { choice: "ambiguous", confidence: 1 } },
	]) {
		decide.mockResolvedValueOnce({ ...answers, ...change });
		expect((await routeConversation(current, { decide })).advice).toBeUndefined();
	}
	for (const variant of [
		{ ...current, hasQuote: true },
		{ ...current, recent: [message, reply, { ...next, speaker: "family2" }] },
		{ ...current, previous: "different-thread" },
	])
		expect((await routeConversation(variant, { decide })).advice).toBeUndefined();
});

it("distinguishes the recipient of a verified follow-up and connects a goal even with weak topic labels", async () => {
	const { run, ai } = binding();
	const engine = createDecisionEngine(ai, "test");
	const current = {
		...input,
		previous: "internal-thread",
		priorMonthly: true,
		recent: [
			message,
			{
				...message,
				id: "answer:fixture",
				role: "assistant" as const,
				text: "一部の支出が未分類です",
			},
			{ ...message, id: "follow", text: "残った分の整理を進めたいな" },
		],
	};
	const answers = {
		...result,
		thread: { choice: "unrelated", confidence: 0.51 },
		relation: { choice: "advice", confidence: 0.72 },
		intent: { choice: "other", confidence: 0.7 },
		evidence: { choice: "resume_analysis", confidence: 0.98 },
	};
	const recipient = { choice: "assistant", confidence: 0.97 };
	const reply = (extra: Record<string, unknown>) => {
		run.mockResolvedValueOnce(
			Response.json({ answers: { ...answers, directed_to_bot: recipient, ...extra } }),
		);
		return routeConversation(current, engine);
	};
	expect(await reply({})).toMatchObject({
		directed: true,
		thread: current.previous,
		continued: true,
		need: "resume_analysis",
	});
	expect(run).toHaveBeenCalledOnce();
	expect(run.mock.calls[0]?.[0].query.questions.directed_to_bot.type).toBe("choice");
	const context = JSON.parse(run.mock.calls[0]?.[0].query.input);
	expect(context.recent.map((m: { turn?: string }) => m.turn)).toEqual(["request", "answer"]);
	expect(context.recent[context.replyToSelf.reply].speaker).toBe("bot");
	expect(context.recent[context.replyToSelf.request].speaker).toBe(context.latest.speaker);
	const other = JSON.parse(
		decisionRequest({
			...current,
			recent: [...current.recent.slice(0, 2), { ...message, id: "other", speaker: "other" }],
		}).input,
	);
	expect(other.replyToSelf).toBeUndefined();
	expect(other.recent.every((m: { turn?: string }) => !m.turn)).toBe(true);
	for (const direct of [
		{ choice: "family", confidence: 1 },
		{ choice: "unclear", confidence: 1 },
		{ ...recipient, confidence: 0.59 },
	]) {
		const held = await reply({ directed_to_bot: direct });
		expect(held.directed).toBeUndefined();
		expect(held.need).toBeUndefined();
		expect(held.continued).toBeUndefined();
	}
	for (const conflict of [
		{ thread: { choice: "ambiguous", confidence: 1 } },
		{ relation: { choice: "independent", confidence: 1 } },
		{ intent: { choice: "remember", confidence: 1 } },
		{ evidence: { choice: "resume_analysis", confidence: 0.7 } },
	])
		expect((await reply(conflict)).continued).toBeUndefined();
	expect(
		decisionRequest({
			...current,
			recent: [message, current.recent[1] ?? message, { ...message, speaker: "other" }],
		}).questions.directed_to_bot.type,
	).toBe("noul");
	await expect(reply({ directed_to_bot: { choice: "invalid", confidence: 1 } })).rejects.toThrow();
});

it("requires a single matching source, recipient and goal for continuing a read", async () => {
	const context = {
		...input,
		previous: "internal-thread",
		previousSource: "list_tasks",
		recent: [
			message,
			{
				...message,
				id: "answer:prior",
				role: "assistant" as const,
				text: "持ち物の準備がまだです",
			},
			{ ...message, id: "next", text: "次にどう進めればいいかな" },
		],
	};
	const selected = {
		...result,
		directed_to_bot: { noul: 0.91, confidence: 0.91 },
		evidence: { choice: "previous_result", confidence: 0.93 },
		intent: { choice: "other", confidence: 1 },
	};
	const decide = vi.fn().mockResolvedValue(selected);
	expect(await routeConversation(context, { decide })).toMatchObject({
		mode: "read",
		directed: true,
		need: "previous_result",
		approval: true,
		continued: true,
	});
	const followup = {
		...selected,
		thread: { choice: "t0", confidence: 1 },
		evidence: { choice: "none", confidence: 0.5 },
		relation: { choice: "advice", confidence: 0.95 },
	};
	decide.mockResolvedValueOnce(followup);
	expect(await routeConversation(context, { decide })).toMatchObject({
		mode: "read",
		approval: true,
		need: "previous_result",
	});
	for (const change of [
		{ evidence: undefined },
		{ evidence: { choice: "unsupported", confidence: 0.2 } },
		{ needs_history: yes },
		{ thread: { choice: "new", confidence: 1 } },
		{ evidence: { choice: "card", confidence: 0.98 } },
		{ directed_to_bot: { choice: "assistant", noul: 0.59, confidence: 0.59 } },
	]) {
		decide.mockResolvedValueOnce({ ...followup, ...change });
		expect((await routeConversation(context, { decide })).need).not.toBe("previous_result");
	}
	const sameList = {
		...selected,
		relation: { choice: "continuation", confidence: 0.91 },
		evidence: { choice: "list_tasks", confidence: 0.92 },
	};
	decide.mockResolvedValueOnce(sameList);
	expect(await routeConversation(context, { decide })).toMatchObject({
		need: "list_tasks",
		mode: "read",
	});
	decide.mockResolvedValueOnce({
		...sameList,
		evidence: { choice: "list_reminders", confidence: 0.99 },
	});
	expect(await routeConversation(context, { decide })).toMatchObject({
		need: "list_reminders",
		mode: "read",
		approval: true,
	});
	for (const change of [
		{ directed_to_bot: { noul: 0.89, confidence: 0.89 } },
		{ evidence: { choice: "previous_result", confidence: 0.89 } },
		{ evidence: { choice: "resume_analysis", confidence: 1 } },
		{ intent: { choice: "spending", confidence: 1 } },
		{ intent: { choice: "remember", confidence: 1 } },
		{ thread: { choice: "ambiguous", confidence: 1 } },
	]) {
		decide.mockResolvedValueOnce({ ...selected, ...change });
		const resolved = await routeConversation(context, { decide });
		expect(resolved).toMatchObject({ mode: "read", approval: true });
		expect(resolved.intent).not.toBe("remember");
		if (change.thread) expect(resolved.clarification).toBeTruthy();
	}
	for (const change of [
		{ previousSource: "" },
		{ hasQuote: true },
		{ previousSource: "unrecognized" },
	]) {
		const resolved = await routeConversation({ ...context, ...change }, { decide });
		expect(resolved).toMatchObject({ mode: "read", approval: true });
		if (change.hasQuote) expect(resolved.continued).toBeUndefined();
	}
});

it("cannot use an intermediate recipient decision to act or accept an improvement", async () => {
	for (const choice of [
		"preferences",
		"remember",
		"forget",
		"finish",
		"draft",
		"investigate",
		"other",
	]) {
		const decide = vi.fn().mockResolvedValue({
			...result,
			directed_to_bot: { noul: 0.7, confidence: 1 },
			intent: { choice, confidence: 1 },
			improvement_request: choice === "other" ? yes : no,
		});
		const route = await routeConversation(input, { decide });
		expect(route.answered).toBeUndefined();
		expect(route.improvement).toBeUndefined();
		expect(route).toEqual({
			mode: "read",
			approval: true,
			directed: true,
			thread: "internal-thread",
			...(["other", "investigate"].includes(choice) ? {} : { intent: choice }),
		});
		expect(decide).toHaveBeenCalledOnce();
	}
});

it("does not let a matching topic or a proposed action override an explicit other recipient", async () => {
	const { run, ai } = binding();
	const turn = {
		...input,
		previous: "internal-thread",
		previousSource: "list_tasks",
		recent: [
			message,
			{ ...message, role: "assistant" as const, id: "answer:1", text: "候補はこちらです" },
			{ ...message, id: "next", text: "二つ目でいい？" },
		],
	};
	for (const choice of ["unclear", "family"]) {
		run.mockResolvedValueOnce(
			Response.json({
				answers: {
					...result,
					directed_to_bot: { choice, confidence: 1 },
					relation: { choice: "continuation", confidence: 1 },
					should_participate: yes,
					should_propose_job: yes,
				},
			}),
		);
		expect(await routeConversation(turn, createDecisionEngine(ai, "test"))).toEqual({
			mode: "observe",
			thread: "internal-thread",
		});
	}
	expect(run).toHaveBeenCalledTimes(2);
});
it("keeps an addressed request answerable while another question is pending", async () => {
	const decide = vi.fn().mockResolvedValue({
		...result,
		directed_to_bot: yes,
		relation: { choice: "unclear", confidence: 1 },
	});
	const route = await routeConversation(
		{ ...input, pending: { thread: "t", text: "どちらですか？", improvement: false } },
		{ decide },
	);
	expect(route).toMatchObject({ mode: "respond", directed: true, approval: true });
	expect(route.clarification).toBeTruthy();
	expect(route.answered).toBeUndefined();
});

it("keeps an addressed read when proactive participation is also selected", async () => {
	const decide = vi.fn().mockResolvedValue({
		...result,
		directed_to_bot: yes,
		should_participate: yes,
		intent: { choice: "spending", confidence: 1 },
	});
	expect(await routeConversation(input, { decide })).toMatchObject({
		mode: "read",
		intent: "spending",
		approval: true,
		directed: true,
	});
});
it("does not clear an unanswered question on a family message", async () => {
	const decide = vi
		.fn()
		.mockResolvedValue({ ...result, relation: { choice: "answer", confidence: 1 } });
	expect(
		await routeConversation(
			{ ...input, pending: { thread: "internal-thread", text: "何時？", improvement: false } },
			{ decide },
		),
	).toEqual({ mode: "observe" });
});

it("uses only the delivered reply for a possible follow-up below the threshold for reading records", async () => {
	const current = {
		...input,
		previous: "internal-thread",
		recent: [
			message,
			{ ...message, role: "assistant" as const, id: "answer:prior", text: "前の候補です" },
			{ ...message, id: "next" },
		],
	};
	const decide = vi.fn().mockResolvedValue({
		...result,
		directed_to_bot: { choice: "assistant", noul: 0.59, confidence: 0.59 },
		evidence: { choice: "previous_result", confidence: 1 },
	});
	expect(JSON.parse(decisionRequest(current).input).replyToSelf).toBeDefined();
	expect(await routeConversation(current, { decide })).toEqual({
		mode: "observe",
		thread: current.previous,
	});
});
it("keeps the same read access for a follow-up and a separate request", async () => {
	const context = {
		...input,
		previous: "internal-thread",
		recent: [
			message,
			{ ...message, id: "answer:prior", role: "assistant" as const, text: "候補が二つあります" },
			{ ...message, id: "next", text: "後の方をもう少し説明して" },
		],
	};
	for (const choice of ["spending", "other"]) {
		const decide = vi.fn().mockResolvedValue({
			...result,
			directed_to_bot: { choice: "assistant", noul: 0.81, confidence: 0.81 },
			intent: { choice, confidence: 0.99 },
		});
		expect(await routeConversation(context, { decide })).toEqual({
			mode: "read",
			directed: true,
			approval: true,
			thread: context.previous,
			...(choice === "spending" ? { intent: choice } : {}),
		});
		decide.mockResolvedValueOnce({
			...result,
			directed_to_bot: { choice: "assistant", noul: 0.81, confidence: 0.81 },
			thread: { choice: "new", confidence: 1 },
		});
		expect((await routeConversation(context, { decide })).thread).toBeUndefined();
	}
});
it("cannot promote a simulation to an action on a conflicting intent", async () => {
	const decide = vi.fn();
	for (const choice of ["once", "remember", "preferences", "finish", "other"]) {
		decide.mockResolvedValueOnce({
			...result,
			directed_to_bot: yes,
			intent: { choice, confidence: 1 },
			evidence: { choice: "consult", confidence: 1 },
		});
		const route = await routeConversation(input, { decide });
		if (choice === "other") expect(route.mode).toBe("read");
		else {
			expect(route.clarification).toBeTruthy();
			expect(route.intent).toBeUndefined();
		}
	}
});

it("asks for direction when a likely assistant request conflicts with its previous source", async () => {
	const context = {
		...input,
		previous: "internal-thread",
		previousSource: "list_tasks",
		recent: [
			message,
			{ ...message, id: "answer:prior", role: "assistant" as const, text: "先ほどの確認結果です" },
			{ ...message, id: "next", text: "もう一つの方も知りたい" },
		],
	};
	const decide = vi.fn().mockResolvedValue({
		...result,
		directed_to_bot: { choice: "assistant", noul: 0.91, confidence: 0.91 },
		thread: { choice: "new", confidence: 1 },
		intent: { choice: "household", confidence: 1 },
	});
	const route = await routeConversation(context, { decide });
	expect(route.clarification).toBeUndefined();
	expect(route.thread).toBeUndefined();
	expect(route).toMatchObject({ mode: "read", approval: true, intent: "household" });
	decide.mockResolvedValueOnce({
		...result,
		directed_to_bot: { choice: "assistant", noul: 0.91, confidence: 0.91 },
		thread: { choice: "ambiguous", confidence: 1 },
	});
	const ambiguous = await routeConversation(context, { decide });
	expect(ambiguous.clarification).toBeTruthy();
	expect(ambiguous.thread).toBeUndefined();
});

it("accepts a verified repeated read when the answer format is uncertain but the intent and relation agree", async () => {
	const context = {
		...input,
		previous: "internal-thread",
		previousSource: "spending",
		priorMonthly: true,
		recent: [
			message,
			{ ...message, role: "assistant" as const, id: "answer:prior", text: "前月との比較です" },
			{ ...message, id: "next", text: "回数が減ったのはどうして？" },
		],
	};
	const agree = {
		...result,
		directed_to_bot: { choice: "assistant", noul: 0.92, confidence: 0.92 },
		relation: { choice: "spending_detail", confidence: 0.92 },
		intent: { choice: "spending", confidence: 0.91 },
		evidence: { choice: "none", confidence: 0.6 },
	};
	const decide = vi.fn().mockResolvedValue(agree);
	expect(await routeConversation(context, { decide })).toMatchObject({
		directed: true,
		need: "resume_card",
		mode: "read",
		approval: true,
	});
	for (const change of [
		{ relation: { choice: "independent", confidence: 1 } },
		{ thread: { choice: "new", confidence: 1 } },
		{ intent: { choice: "spending", confidence: 0.89 } },
		{ evidence: { choice: "list_tasks", confidence: 1 } },
		{ directed_to_bot: { choice: "family", noul: 0, confidence: 1 } },
	]) {
		decide.mockResolvedValueOnce({ ...agree, ...change });
		expect((await routeConversation(context, { decide })).need).not.toBe("resume_card");
	}
});

it("keeps the recipient question for the same speaker's pending exchange without granting action", async () => {
	const previous = "internal-thread";
	const context = {
		...input,
		previous,
		pending: { text: "優先する条件は？", thread: previous, latest: true, improvement: false },
		recent: [
			message,
			{
				...message,
				role: "assistant" as const,
				id: "answer:last",
				text: "候補は二つ。優先する条件は？",
			},
			{ ...message, id: "next", text: "余裕がある方がいいな" },
		],
	};
	const request = decisionRequest(context);
	expect(request.questions.directed_to_bot.type).toBe("choice");
	expect(request.questions.reply_quality).toBeUndefined();
	const decide = vi.fn().mockResolvedValue({
		...result,
		directed_to_bot: { choice: "assistant", confidence: 0.8, noul: 0.8 },
		relation: { choice: "answer", confidence: 1 },
		intent: { choice: "once", confidence: 1 },
	});
	expect(await routeConversation(context, { decide })).toEqual({
		mode: "read",
		directed: true,
		thread: previous,
		approval: true,
		intent: "once",
	});
	for (const diff of [{ latest: false }, { improvement: true }, { thread: "other" }]) {
		const other = { ...context, pending: { ...context.pending, ...diff } };
		expect(decisionRequest(other).questions.directed_to_bot.type).toBe("noul");
		expect(await routeConversation(other, { decide })).toEqual({ mode: "observe" });
	}
	for (const choice of ["family", "unclear"]) {
		decide.mockResolvedValueOnce({
			...result,
			directed_to_bot: { choice, confidence: 1, noul: 0 },
			relation: { choice: "answer", confidence: 1 },
		});
		expect((await routeConversation(context, { decide })).mode).toBe("observe");
	}
});

it.each([8, 12])("fits twenty long turns and %i unrelated goals in one decision", async (count) => {
	const long = "あ".repeat(320);
	const recent = Array.from({ length: 21 }, (_, i) => ({
		...message,
		text: long,
		id: String(i),
		occurredAt: i,
	}));
	const candidates = Array.from({ length: count }, (_, i) => ({
		id: `x${i}`,
		title: long,
		monthly: true,
		summary: long,
		status: "active",
		resume: {
			goal: { ...message, text: long },
			kind: "spending",
			purpose: "resume_analysis",
			month: "2024-06",
			gap: "read",
		},
		messages: Array.from({ length: 3 }, (_, j) => ({ ...message, text: long, id: `h${i}${j}` })),
	}));
	const context = {
		...input,
		recent,
		candidates,
		previous: "x0",
		pending: { thread: "x0", text: long, improvement: false },
	};
	const req = decisionRequest(context);
	const data = JSON.parse(req.input);
	expect(new TextEncoder().encode(JSON.stringify(req)).length).toBeLessThan(19900);
	expect(data.recent).toHaveLength(20);
	expect(data.threads).toHaveLength(count);
	expect(data.latest.text).toBe(long);
	expect(data.threads[0].result).toContain("read");
	const latest = { ...message, text: long.repeat(15) };
	const route = await routeConversation(
		{ ...context, recent: [...recent.slice(0, -1), latest] },
		{
			decide: async () => ({
				...result,
				directed_to_bot: yes,
				external: { choice: "normal", confidence: 1 },
			}),
		},
	);
	expect(route).toMatchObject({ mode: "read", approval: true, external: "unknown" });
});

it("uses weak signals for a unique read only, never to resolve an explicit ambiguity", async () => {
	const context = {
		...input,
		passive: false,
		previous: "internal-thread",
		recent: exchange({ id: "answer:old" }, { id: "current", text: "もう少し掘り下げたい" }),
		candidates: [
			{
				id: "internal-thread",
				messages: [message],
				resume: { kind: "spending", purpose: "card", month: "2026-05", gap: null, goal: message },
			},
		],
	};
	const decide = async (choice: string) =>
		routeConversation(context, {
			decide: async () => ({
				...result,
				thread: { choice, confidence: 0.7 },
				intent: { choice: "spending", confidence: 0.74 },
				relation: { choice: "advice", confidence: 0.68 },
				evidence: { choice: "resume_analysis", confidence: 0.74 },
			}),
		});
	expect(await decide("new")).toMatchObject({
		tentative: true,
		thread: "internal-thread",
		mode: "read",
		approval: true,
	});
	expect((await decide("ambiguous")).thread).toBeUndefined();
});

it("uses agreement between the selected topic, source and request when only the relation is weak", async () => {
	const context = {
		...input,
		previous: "internal-thread",
		previousSource: "spending",
		priorMonthly: true,
		candidates: [
			{
				id: "internal-thread",
				messages: [message],
				resume: {
					kind: "spending",
					goal: message,
					purpose: "analysis",
					month: "2026-04",
					gap: null,
				},
			},
		],
		recent: exchange(
			{ id: "answer:earlier", text: "先ほどの内訳です" },
			{ id: "latest", text: "元の集計も見たい" },
		),
	};
	const route = (choice: string, evidence?: string) =>
		routeConversation(context, {
			decide: async () => ({
				...result,
				...(evidence ? { evidence: { choice: evidence, confidence: 1 } } : {}),
				directed_to_bot: yes,
				thread: { choice, confidence: 0.97 },
				intent: { choice: "spending", confidence: 0.99 },
				relation: { choice: "spending_detail", confidence: 0.72 },
			}),
		});
	expect(await route("t0")).toMatchObject({
		mode: "read",
		thread: "internal-thread",
		approval: true,
		spendingDetail: true,
	});
	expect((await route("t0", "none")).asksTarget).toBe(true);
	expect(await route("t0", "card")).toMatchObject({
		mode: "read",
		need: "card",
		thread: "internal-thread",
		spendingDetail: true,
	});
	for (const evidence of ["list_tasks", "none"])
		expect((await route("t0", evidence)).clarification).toBeTruthy();
	for (const choice of ["ambiguous", "new", "search"])
		expect((await route(choice)).thread).toBeUndefined();
});

it("repeats the failed local work only for the selected topic, speaker and verified condition", async () => {
	const context = {
		...input,
		previous: "internal-thread",
		candidates: [
			{
				id: "internal-thread",
				messages: [message],
				matchesTarget: true,
				resume: { kind: "spending", purpose: "read", month: "2026-03", goal: message, gap: "read" },
			},
		],
		recent: exchange(
			{ id: "answer:failed", text: "照会できませんでした" },
			{ id: "condition", text: "3月の方だよ" },
		),
	};
	const answers = {
		...result,
		directed_to_bot: yes,
		relation: { choice: "continuation", confidence: 0.76 },
		intent: { choice: "other", confidence: 0.79 },
		evidence: { choice: "card", confidence: 0.71 },
	};
	expect(await routeConversation(context, { decide: async () => answers })).toMatchObject({
		thread: "internal-thread",
		mode: "read",
		tentative: true,
		need: "resume_analysis",
	});
	const sameTarget = { ...answers, relation: { choice: "continuation", confidence: 0.46 } };
	expect(await routeConversation(context, { decide: async () => sameTarget })).toMatchObject({
		mode: "read",
		tentative: true,
		need: "resume_analysis",
	});
	for (const change of [{ thread: { choice: "t0", confidence: 0.82 } }, { needs_history: yes }]) {
		expect(
			(await routeConversation(context, { decide: async () => ({ ...sameTarget, ...change }) }))
				.need,
		).toBeUndefined();
	}
	const correction = {
		...answers,
		relation: { choice: "correction", confidence: 0.54 },
		evidence: { choice: "none", confidence: 0.92 },
	};
	expect(await routeConversation(context, { decide: async () => correction })).toMatchObject({
		thread: "internal-thread",
		need: "resume_analysis",
		mode: "read",
		tentative: true,
	});
	for (const change of [
		{ relation: { choice: "independent", confidence: 1 } },
		{ thread: { choice: "ambiguous", confidence: 1 } },
		{ intent: { choice: "spending", confidence: 1 } },
		{ evidence: { choice: "consult", confidence: 1 } },
		{ evidence: { choice: "card", confidence: 1 } },
	])
		expect(
			(await routeConversation(context, { decide: async () => ({ ...answers, ...change }) })).need,
		).not.toBe("resume_analysis");
	for (const change of [
		{ matchesTarget: false },
		{
			resume: {
				kind: "spending",
				purpose: "read",
				month: "2026-03",
				goal: { ...message, speaker: "other" },
				gap: "read",
			},
		},
	])
		expect(
			(
				await routeConversation(
					{ ...context, candidates: context.candidates.map((c) => ({ ...c, ...change })) },
					{ decide: async () => answers },
				)
			).need,
		).not.toBe("resume_analysis");
});

it.each(["list_tasks", "spending"])(
	"keeps a corroborated same-speaker exchange as read-only context for %s",
	async (kind) => {
		const context = {
			...input,
			previous: "internal-thread",
			recent: exchange(
				{ id: "answer:task" },
				{ id: "next", text: "もとの記録ってどこまで残ってる？" },
			),
			candidates: [
				{
					id: "internal-thread",
					messages: [message],
					resume: { kind, purpose: "read", month: null, gap: null, goal: message },
				},
			],
		};
		const choice = {
			...result,
			directed_to_bot: yes,
			thread: { choice: "t0", confidence: 0.71 },
			relation: { choice: "continuation", confidence: 0.72 },
			intent: { choice: "other", confidence: 0.72 },
			evidence: { choice: "none", confidence: 0.68 },
		};
		const route = await routeConversation(context, { decide: async () => choice });
		expect(route).toMatchObject({
			mode: "read",
			approval: true,
			tentative: true,
			thread: context.previous,
		});
		expect(route.intent).toBeUndefined();
		for (const change of [
			{ relation: { choice: "independent", confidence: 0.78 } },
			{ thread: { choice: "new", confidence: 0.7 } },
			{ thread: { choice: "ambiguous", confidence: 1 } },
			{ evidence: { choice: "list_reminders", confidence: 1 } },
		]) {
			expect(
				(await routeConversation(context, { decide: async () => ({ ...choice, ...change }) }))
					.tentative,
			).toBeUndefined();
		}
		expect(
			(
				await routeConversation(
					{
						...context,
						recent: [
							...context.recent.slice(0, -1),
							{ ...message, id: "next", speaker: "different" },
						],
					},
					{ decide: async () => choice },
				)
			).thread,
		).toBeUndefined();
	},
);

it("keeps another selected request separate from a question about the active target", async () => {
	const context = {
		...input,
		passive: false,
		previous: "internal-thread",
		pending: {
			text: "どの相談ですか？",
			thread: "internal-thread",
			latest: true,
			target: true,
			improvement: false,
		},
		recent: exchange({ id: "answer:which" }, { id: "latest", text: "旅行の方を続けよう" }),
		candidates: [...input.candidates, { id: "trip", messages: [message] }],
	};
	for (const choice of ["t1", "new"])
		for (const relation of [
			{ choice: "unclear", confidence: 0.65 },
			{ choice: "continuation", confidence: 0.98 },
		]) {
			const route = await routeConversation(context, {
				decide: async () => ({
					...result,
					thread: { choice, confidence: 0.98 },
					relation,
				}),
			});
			expect(route.thread).toBe(choice === "new" ? undefined : "trip");
			expect(route.answered).toBeUndefined();
			expect(route.clarification).toBeUndefined();
			expect(route.tentative).toBeUndefined();
		}
});

it("uses the latest verified purpose only for a compatible supplement", async () => {
	const context = {
		...input,
		previous: "internal-thread",
		previousSource: "spending",
		priorMonthly: true,
		recent: exchange({ id: "answer:old" }, { id: "now", text: "その分を補足するね" }),
		candidates: [
			{
				id: "internal-thread",
				messages: [message],
				resume: {
					kind: "spending",
					purpose: "resume_analysis",
					gap: null,
					month: "2026-04",
					goal: message,
				},
			},
		],
	};
	const resolve = (mode: string) =>
		routeConversation(
			{
				...context,
				...(mode === "quote" ? { hasQuote: true, quotedThread: "internal-thread" } : {}),
			},
			{
				decide: async () => ({
					...result,
					directed_to_bot: yes,
					schedule_read: mode === "schedule" || mode === "quote" ? yes : no,
					needs_history: mode === "history" ? yes : no,
					relation: { choice: mode === "separate" ? "independent" : "continuation", confidence: 1 },
					intent: { choice: mode === "read" ? "spending" : "other", confidence: 1 },
					evidence: { choice: "none", confidence: 1 },
				}),
			},
		);
	expect(await resolve("supplement")).toMatchObject({
		need: "previous_result",
		mode: "read",
		approval: true,
	});
	for (const mode of ["quote", "history", "read", "schedule", "separate"])
		expect((await resolve(mode)).need, mode).not.toBe("previous_result");
});

it("carries the basis of a delivered proposal across a different conversation only when returning to it", async () => {
	const resolve = (mode: string) =>
		routeConversation(
			{
				...input,
				previous: "different",
				recent: exchange(
					{ id: "answer:other" },
					{ id: "latest", text: "さっきの案で一部を残した理由は？" },
				),
				candidates: [
					{
						id: "internal-thread",
						messages: [message],
						...(mode === "newPeriod" ? { matchesTarget: true } : {}),
						resume: {
							kind: "spending",
							purpose: mode === "plain" ? "card" : "resume_analysis",
							goal: message,
							month: "2026-04",
							gap: null,
						},
					},
					{ id: "different", messages: [] },
				],
			},
			{
				decide: async () => ({
					...result,
					directed_to_bot: yes,
					needs_history: mode === "history" ? yes : no,
					relation: { choice: "continuation", confidence: 0.8 },
					evidence: {
						choice:
							mode === "newRead"
								? "card"
								: mode === "tasks"
									? "list_tasks"
									: mode === "total" || mode === "unclear"
										? "none"
										: "previous_result",
						confidence: mode === "newRead" || mode === "total" ? 1 : 0.65,
					},
					intent: { choice: "spending", confidence: 1 },
				}),
			},
		);
	expect(await resolve("explain")).toMatchObject({
		mode: "read",
		tentative: true,
		need: "previous_result",
		thread: "internal-thread",
	});
	for (const mode of ["plain", "newRead", "history", "newPeriod", "total", "unclear", "tasks"]) {
		const route = await resolve(mode);
		expect(route.advice, mode).not.toBe(true);
		expect(route.need, mode).not.toBe("previous_result");
	}
});

it("only bridges a weak follow-up on the owner's latest delivered question without accepting an action", async () => {
	const pending = {
		thread: "internal-thread",
		text: "確認しますか？",
		latest: true,
		improvement: false,
	};
	const context = {
		...input,
		previous: pending.thread,
		pending,
		recent: exchange({ id: "answer:source" }, { id: "now", text: "さっきの理由は？" }),
		candidates: [
			{
				id: pending.thread,
				messages: [message],
				resume: { kind: null, month: null, purpose: "respond", gap: null, goal: message },
			},
		],
	};
	const decision = {
		...result,
		directed_to_bot: yes,
		relation: { choice: "continuation", confidence: 0.72 },
		intent: { choice: "other", confidence: 1 },
		evidence: { choice: "none", confidence: 0.52 },
	};
	const engine = { decide: async () => decision };
	expect(await routeConversation(context, engine)).toMatchObject({
		thread: pending.thread,
		tentative: true,
		mode: "read",
		approval: true,
	});
	expect((await routeConversation(context, engine)).answered).toBeUndefined();
	for (const p of [{ latest: false }, { improvement: true }, { thread: "other" }]) {
		const route = await routeConversation({ ...context, pending: { ...pending, ...p } }, engine);
		expect(route.answered).toBeUndefined();
		expect(route.tentative).toBeUndefined();
	}
	for (const choice of ["family", "unclear"] as const)
		expect(
			(
				await routeConversation(context, {
					decide: async () => ({ ...decision, directed_to_bot: { ...yes, choice } }),
				})
			).mode,
		).toBe("observe");
	for (const change of [
		{ relation: { choice: "independent", confidence: 0.8 } },
		{ thread: { choice: "ambiguous", confidence: 0.94 } },
		{ intent: { choice: "remember", confidence: 1 } },
	]) {
		const route = await routeConversation(context, {
			decide: async () => ({ ...decision, ...change }),
		});
		expect(route.answered).toBeUndefined();
		expect(route.tentative).toBeUndefined();
	}
});

it("resolves only the topic after retrieving history, preserving the original request and restrictions", async () => {
	const { run, ai } = binding();
	const initial = {
		mode: "read" as const,
		directed: true as const,
		external: "local" as const,
		lookup: true,
		thread: "internal-thread",
		continued: false,
		intent: "household" as const,
	};
	const resolve = () =>
		resolveContext(
			input,
			initial,
			createDecisionEngine(ai, "test"),
			{ generate: async () => "手がかり" },
			async () => input.candidates,
		);
	run.mockResolvedValueOnce(
		Response.json({ answers: { thread: { choice: "t0", confidence: 1 } } }),
	);
	expect(await resolve()).toMatchObject({ ...initial, thread: "internal-thread" });
	expect(Object.keys(run.mock.calls[0]?.[0].query.questions)).toEqual(["thread"]);
	run.mockResolvedValueOnce(
		Response.json({
			answers: {
				thread: { choice: "new", confidence: 1 },
				intent: { choice: "forget", confidence: 1 },
				external: { choice: "normal", confidence: 1 },
				relation: { choice: "answer", confidence: 1 },
			},
		}),
	);
	const fresh = await resolve();
	expect(fresh).toMatchObject({
		mode: "read",
		intent: "household",
		external: "local",
		directed: true,
	});
	expect(fresh.thread).toBeUndefined();
	expect(fresh.continued).toBeUndefined();
	expect(fresh.answered).toBeUndefined();
	run.mockResolvedValueOnce(Response.json({ answers: {} }));
	await expect(resolve()).rejects.toThrow();
});

it.each(["t0", "new", "ambiguous"])(
	"preserves tentative and approval boundaries after history selects %s",
	async (choice) => {
		const initial = {
			mode: "respond" as const,
			thread: "internal-thread",
			lookup: true,
			intent: "spending" as const,
			external: "normal" as const,
			tentative: true as const,
			approval: true,
		};
		const rerouted = await resolveContext(
			input,
			initial,
			{ decide: vi.fn().mockResolvedValue({ thread: { choice, confidence: 1 } }) },
			{ generate: async () => "手がかり" },
			async () => input.candidates,
		);
		expect(rerouted).toMatchObject({ tentative: true, approval: true, external: "normal" });
		expect(rerouted.thread).toBe(choice === "t0" ? initial.thread : undefined);
	},
);

it("does not replace a clear family request with tentative product feedback", async () => {
	const answers = {
		...result,
		directed_to_bot: yes,
		improvement_request: { noul: 0.7, confidence: 0.8 },
	};
	const decide = vi.fn();
	for (const choice of ["remember", "preferences", "spending"]) {
		decide.mockResolvedValue({ ...answers, intent: { choice, confidence: 0.99 } });
		const route = await routeConversation({ ...input, passive: false }, { decide });
		expect(route).toMatchObject({ intent: choice, approval: true });
		expect(route.improvement).toBeUndefined();
	}
	for (const choice of ["read_link", "once", "other"]) {
		decide.mockResolvedValue({ ...answers, intent: { choice, confidence: 1 } });
		expect(await routeConversation({ ...input, passive: false }, { decide })).toMatchObject({
			improvement: "ask",
		});
	}
});

it.each(["advice", "answer"])(
	"keeps restrictions on tentative feedback when resolving %s",
	async (relation) => {
		const pending = relation === "answer";
		const current = {
			...input,
			passive: false,
			previous: "internal-thread",
			previousSource: "spending",
			priorMonthly: true,
			recent: exchange(
				{ id: "answer:1", text: monthlyHistory },
				{ id: "more", text: "内訳の扱いを変えたい" },
			),
			...(pending
				? {
						pending: {
							thread: "internal-thread",
							latest: true,
							improvement: false,
							text: "どんな扱いにしますか？",
						},
					}
				: {}),
		};
		const decide = vi.fn().mockResolvedValue({
			...result,
			directed_to_bot: yes,
			improvement_request: { noul: 0.7, confidence: 0.8 },
			intent: { choice: pending ? "remember" : "spending", confidence: 0.99 },
			relation: { choice: relation, confidence: 0.99 },
			evidence: { choice: pending ? "none" : "analysis", confidence: 0.99 },
			external: { choice: "normal", confidence: 0.99 },
		});
		expect(await routeConversation(current, { decide })).toMatchObject({
			tentative: true,
			approval: true,
			thread: "internal-thread",
		});
	},
);

it("uses corroboration only for the recipient, preserving the actual read request", async () => {
	const current = {
		...input,
		previous: "internal-thread",
		recent: exchange({ id: "answer:prior" }, { id: "next", text: "もう一つの一覧も確認したい" }),
	};
	for (const confidence of [0.55, 0.6, 0.9]) {
		const route = await routeConversation(current, {
			decide: async () => ({
				...result,
				directed_to_bot: { choice: "assistant", noul: confidence, confidence },
				relation: { choice: "continuation", confidence: 0.78 },
				evidence: { choice: "list_reminders", confidence: 1 },
			}),
		});
		expect(route).toMatchObject({
			mode: "read",
			approval: true,
			directed: true,
			need: "list_reminders",
			thread: current.previous,
		});
		if (confidence < 0.6) expect(route.tentative).toBe(true);
	}
});

it("keeps a verified source when the target changes across topic confidence bands", async () => {
	const current = {
		...input,
		previous: "internal-thread",
		previousSource: "spending",
		period: "2031-02",
		recent: exchange({ id: "answer:prior" }, { id: "next", text: "2月の分はどう？" }),
		candidates: [
			{
				id: "internal-thread",
				messages: [message],
				matchesTarget: false,
				resume: { goal: message, kind: "spending", month: "2031-01", purpose: "card", gap: null },
			},
		],
	};
	const read = (topic: number, link: number, evidence: string) =>
		routeConversation(current, {
			decide: async () => ({
				...result,
				directed_to_bot: yes,
				thread: { choice: "t0", confidence: topic },
				relation: { choice: "continuation", confidence: link },
				intent: { choice: "other", confidence: 0.68 },
				evidence: { choice: evidence, confidence: 0.88 },
			}),
		});
	for (const confidence of [0.4, 0.79, 0.8, 0.99])
		for (const link of [0.72, 0.97]) {
			expect(await read(confidence, link, "none")).toMatchObject({
				mode: "read",
				approval: true,
				need: "previous_result",
				thread: current.previous,
			});
			expect((await read(confidence, link, "list_tasks")).need).not.toBe("previous_result");
		}
});

it("checks originals before asking about a weakly ambiguous topic, without granting an action", async () => {
	const route = await routeConversation(input, {
		decide: async () => ({
			...result,
			directed_to_bot: yes,
			thread: { choice: "ambiguous", confidence: 0.44 },
		}),
	});
	expect(route).toMatchObject({
		mode: "read",
		lookup: true,
		tentative: true,
		approval: true,
		asksTarget: true,
	});
	const lookup = (choice: string) =>
		resolveContext(
			input,
			route,
			{ decide: async () => ({ ...result, thread: { choice, confidence: 1 } }) },
			{ generate: async () => "候補" },
			async () => input.candidates,
		);
	expect(await lookup("unrelated")).toMatchObject({
		asksTarget: true,
		clarification: route.clarification,
	});
	const resolved = await lookup("t0");
	expect(resolved).toMatchObject({
		thread: "internal-thread",
		mode: "read",
		approval: true,
		tentative: true,
	});
	expect(resolved.clarification).toBeUndefined();
});
