import { expect, it, vi } from "vitest";
import { createRespondToMention } from "../../src/application/conversation/respond-to-mention";
import { analyzePhoto } from "../../src/application/photos/analyze-photo";
import { createGeminiTextGenerator } from "../../src/infrastructure/ai/gemini-text-generator";
import { createLineAnswerSender } from "../../src/infrastructure/line/answer-sender";

const incoming = {
	chatType: "group" as const,
	groupId: "family",
	mentioned: true,
	text: "  今日のおすすめ料理は？  ",
	replyToken: "reply",
	eventId: "evt",
	memory: { messageId: "m", epoch: 1 },
};

it.each([
	{ ...incoming, chatType: "user" as const },
	{ ...incoming, chatType: "room" as const },
	{ ...incoming, groupId: "stranger" },
	{ ...incoming, mentioned: false },
	{ ...incoming, text: "  " },
])("does not send excluded messages to the model", async (message) => {
	const reply = vi.fn();
	const enqueue = vi.fn();
	await createRespondToMention({ reply }, "family", { enqueue })(message);
	expect(enqueue).not.toHaveBeenCalled();
	expect(reply).not.toHaveBeenCalled();
});

it("does not queue unrecorded text", async () => {
	const enqueue = vi.fn();
	const { memory: _memory, ...unrecorded } = incoming;
	const failure = vi.fn();
	await createRespondToMention(
		{ reply: vi.fn() },
		"family",
		{ enqueue },
		{ failure, groupSetup: vi.fn() },
	)(unrecorded);
	expect(enqueue).not.toHaveBeenCalled();
	expect(failure).toHaveBeenCalledWith("invalid_payload");
});

it.each(["ping", "x".repeat(2001)])(
	"handles ping and overlong input without paying for generation",
	async (text) => {
		const reply = vi.fn();
		const enqueue = vi.fn();
		await createRespondToMention({ reply }, "family", { enqueue })({ ...incoming, text });
		expect(enqueue).not.toHaveBeenCalled();
		expect(reply).toHaveBeenCalledOnce();
	},
);

it("explains missing AI configuration without affecting ping", async () => {
	const reply = vi.fn();
	await createRespondToMention({ reply }, "family", undefined)(incoming);
	expect(reply).toHaveBeenCalledWith("reply", "AIの接続設定がまだ完了していません。");
});

it("propagates queue failures without sending an untracked reply", async () => {
	const reply = vi.fn();
	const enqueue = vi.fn().mockRejectedValue(new Error("queue unavailable"));
	await expect(createRespondToMention({ reply }, "family", { enqueue })(incoming)).rejects.toThrow(
		"queue unavailable",
	);
	expect(enqueue).toHaveBeenCalledOnce();
	expect(reply).not.toHaveBeenCalled();
});

import { verifiedReply } from "../../src/application/agent/verified-reply";
it("accepts the actual isolated source and refuses a second read after isolation", async () => {
	const read = vi.fn();
	const tools = [{ name: "list_tasks", read, description: "" }];
	const evidence = [{ name: "read_family_calendar", isolated: true as const, output: "" }];
	const turn = { input: { system: "", messages: [] } };
	expect(
		(
			await verifiedReply(
				turn,
				'{"text":"確認済み","source":"read_family_calendar"}',
				evidence,
				tools,
			)
		).answer,
	).toBe("確認済み");
	expect(
		(await verifiedReply(turn, '{"text":"再照会","missing":"list_tasks"}', evidence, tools)).answer,
	).toContain("未確認");
	expect(read).not.toHaveBeenCalled();
});

it("checks all delivered lists before answering a combined follow-up and only supplements missing sources", async () => {
	const finishRead = vi.fn().mockResolvedValue("両方を確認");
	const turn = {
		input: { system: "", messages: [{ role: "user" as const, content: "両方は？" }] },

		requiredRead: ["list_tasks", "list_collections"],
		finishRead,
	};
	const supplied = [{ name: "list_tasks", output: "予定" }];
	const read = vi.fn().mockResolvedValue("買い物");
	const tools = [{ name: "list_collections", description: "", read }];
	expect((await verifiedReply(turn, "未確認", supplied, tools)).answer).toBe("両方を確認");
	expect(read).toHaveBeenCalledOnce();
	for (const item of ["予定", "買い物"])
		expect(JSON.stringify(finishRead.mock.calls)).toContain(item);
	expect((await verifiedReply(turn, "確認済み", supplied, [])).answer).toContain("未確認");
	expect(finishRead).toHaveBeenCalledOnce();
});

it("sends only the current trimmed text to the model", async () => {
	const run = vi.fn(async () =>
		Response.json({
			candidates: [
				{ finishReason: "STOP", content: { parts: [{ text: "  カレーはいかがですか？  " }] } },
			],
		}),
	);
	const generate = createGeminiTextGenerator({ gateway: () => ({ run }) } as unknown as Ai, "test");
	const answer = await generate.generate({
		system: "test",
		messages: [{ role: "user", content: incoming.text.trim() }],
	});
	expect(run).toHaveBeenCalledExactlyOnceWith(
		expect.objectContaining({
			query: expect.objectContaining({
				contents: [{ role: "user", parts: [{ text: "今日のおすすめ料理は？" }] }],
			}),
		}),
		expect.anything(),
	);
	expect(answer).toBe("カレーはいかがですか？");
});

const reader = { read: async () => ({ mimeType: "image/jpeg" as const, data: "image" }) };
it("sends a safe fallback on generation failure without echoing the exception", async () => {
	const generate = vi.fn().mockRejectedValue(new Error("private key"));
	const text = await analyzePhoto("123", reader, { generate });
	expect(generate).toHaveBeenCalledOnce();
	expect(text).not.toContain("private");
	expect(text).toContain("読み取れません");
});

it("limits long answers without splitting emoji surrogate pairs", async () => {
	const answer = await analyzePhoto("123", reader, { generate: async () => "🐟".repeat(3000) });
	expect(answer.length).toBeLessThan(5000);
	expect(answer).toBe("🐟".repeat(2000));
	expect(Array.from(answer)).toHaveLength(2000);
});

it("does not call the model again or send a second reply after a LINE error", async () => {
	const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error("LINE failure"));
	const generate = vi.fn().mockResolvedValue("回答");
	const sender = createLineAnswerSender("token", { ...incoming, receivedAt: Date.now() }, fetcher);
	await expect(sender.reply("reply", await generate())).rejects.toThrow("LINE failure");
	expect(generate).toHaveBeenCalledOnce();
	expect(fetcher).toHaveBeenCalledOnce();
});

it("does not deliver deferred evidence for a different request or infer absence from partial results", async () => {
	const input = { system: "", messages: [] };
	const read = vi.fn(async () => "not for this request");
	const task = { input, requiredRead: "list_tasks" };
	const wrong = await verifiedReply(
		task,
		"結果",
		[{ name: "read_family_assets", isolated: true, output: "", finalRead: read }],
		[],
	);
	expect(wrong.answer).toContain("未確認");
	expect(wrong).not.toHaveProperty("read");
	expect(read).not.toHaveBeenCalled();
	const partial = await verifiedReply(
		task,
		"全部なし",
		[
			{ name: "list_tasks", unavailable: true, output: "" },
			{ name: "list_collections", output: "[]" },
		],
		[],
	);
	expect(partial.answer).toContain("未確認");
	expect(partial.answer).not.toContain("全部なし");
});

it("retains successful inventories even if a required sibling fails first", async () => {
	const finishRead = vi.fn();
	const checked = vi.fn().mockResolvedValue("[]");
	const reply = await verifiedReply(
		{
			input: { system: "", messages: [] },
			requiredRead: ["list_tasks", "list_collections"],
			finishRead,
		},
		"全部なし",
		[],
		[
			{ name: "list_tasks", description: "", read: vi.fn().mockRejectedValue(Error("offline")) },
			{
				name: "list_collections",
				description: "",
				read: checked,
				summary: () => "確認済みのリストは0件",
			},
		],
	);
	expect(checked).toHaveBeenCalledOnce();
	expect(finishRead).not.toHaveBeenCalled();
	expect(reply.answer).toContain("リストは0件");
	expect(reply.answer).toContain("未確認");
});
it("does not claim availability based only on a previous message", async () => {
	const turn = { purpose: "schedule", input: { system: "", messages: [] } };
	for (const rows of [[], [{ name: "search_conversations", output: "空いていた" }]]) {
		const reply = await verifiedReply(turn, "終日空きです", rows, []);
		expect(reply.answer).toContain("未確認");
		expect(reply.answer).not.toContain("終日空き");
	}
});

it("cannot assert availability through a question or an unrelated inventory", async () => {
	const turn = { purpose: "schedule", input: { system: "", messages: [] } };
	const unrelated = [{ name: "get_garbage_schedule", output: "[]" }];
	const reply = await verifiedReply(
		turn,
		'{"text":"終日空きです。何時にしますか？","question":true}',
		unrelated,
		[],
	);
	expect(reply.answer).not.toContain("空きです");
	expect(reply.answer).toContain("いつの予定");
	expect((await verifiedReply(turn, "空きです", unrelated, [])).answer).toContain("未確認");
});
