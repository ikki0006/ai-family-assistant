import { expect, it, vi } from "vitest";
import {
	buildContext,
	contextSize,
	recentContext,
} from "../../src/application/conversation/build-context";
import { eraseRequest } from "../../src/application/conversation/confirmation";
import type { ConversationSnapshot } from "../../src/application/conversation/conversation";
import { receiveConversation } from "../../src/application/conversation/receive-conversation";
import { createRespondToMention } from "../../src/application/conversation/respond-to-mention";
import { organizeMemory } from "../../src/application/memory/organize-memory";
import type { ConversationStore } from "../../src/application/ports/conversation-store";
import { SessionConversationStore } from "../../src/infrastructure/memory/session-conversation-store";
const now = Date.parse("2026-10-04T02:00:00Z");
function snapshot(): ConversationSnapshot {
	return {
		epoch: 0,
		revision: 0,
		messages: Array.from({ length: 8 }, (_, i) => ({
			id: String(i),
			role: "user",
			speaker: "fictional",
			day: "2026-10-04",
			occurredAt: now + i,
			text: `予定${i} ${"話題".repeat(160)}`,
		})),
	};
}
function store(): ConversationStore {
	return {
		append: vi.fn().mockResolvedValue({ messageId: "m", epoch: 0 }),
		snapshot: vi.fn(),
		forget: vi.fn(),
		reset: vi.fn(),
		prune: vi.fn(),
	};
}
it("saves ordinary messages without invoking the response flow; excludes other groups", async () => {
	const memory = store();
	const respond = vi.fn();
	const receive = receiveConversation(memory, "family", respond, () => now);
	const input = {
		eventId: "event",
		messageId: "m",
		occurredAt: now,
		chatType: "group" as const,
		groupId: "family",
		mentioned: false,
		text: "明日はカレー",
		replyToken: "token",
	};
	await receive(input);
	expect(memory.append).toHaveBeenCalledOnce();
	expect(respond).not.toHaveBeenCalled();
	await receive({ ...input, groupId: "other", mentioned: true });
	expect(memory.append).toHaveBeenCalledOnce();
	await receive({ ...input, mentioned: true });
	expect(respond).toHaveBeenCalledWith(
		expect.objectContaining({ memory: { messageId: "m", epoch: 0 } }),
	);
});
it("reset and unsend do not become conversation messages", async () => {
	const memory = store();
	const respond = vi.fn();
	const receive = receiveConversation(memory, "family", respond, () => now);
	const input = {
		eventId: "event",
		messageId: "m",
		occurredAt: now,
		chatType: "group" as const,
		groupId: "family",
		mentioned: true,
		text: "履歴リセット",
		replyToken: "token",
	};
	await receive({ ...input, unsend: true });
	expect(memory.forget).toHaveBeenCalledOnce();
	expect(memory.append).not.toHaveBeenCalled();
	expect(eraseRequest(input.text)).toEqual(eraseRequest("記憶全消去"));
	expect(eraseRequest(input.text)?.subject).toContain("家族の会話履歴");
	expect(memory.reset).not.toHaveBeenCalled();
	expect(respond).not.toHaveBeenCalled();
});
it("bounds Japanese input and keeps the latest question with a separate trusted system prompt", () => {
	const source = snapshot();
	const question = source.messages[7];
	if (question) question.text = "明日の予定は？";
	const input = buildContext(source, now);
	expect(input.messages.at(-1)?.content).toContain("明日の予定は？");
	expect(contextSize(JSON.stringify(input))).toBeLessThan(32_000);
	expect(input.system).toContain("家族");
	expect(input.system).not.toContain("予定0");
});
// The batch precedes three newer messages. Production batches are bounded by size, not a fixed tail.
function olderBatch(original: ConversationSnapshot) {
	return {
		...original,
		day: "2026-10-04",
		previousSummary: "",
		messages: original.messages.slice(0, -3),
	};
}
it("summarizes only older messages and preserves the recent tail", async () => {
	const original = snapshot();
	const generate = vi
		.fn()
		.mockResolvedValue(
			JSON.stringify({ summary: "予定を相談している。", updates: [], retire: [] }),
		);
	const batch = olderBatch(original);
	const { summary } = await organizeMemory(batch, [], { generate }, now);
	expect(generate).toHaveBeenCalledOnce();
	expect(JSON.parse(generate.mock.calls[0]?.[0].messages[0].content).messages).toEqual(
		batch.messages,
	);
	const tail = original.messages.slice(-3);
	const input = buildContext({ ...original, messages: tail, threadSummary: summary }, now);
	expect(input.messages.map((m) => JSON.parse(m.content).text).slice(-3)).toEqual(
		tail.map((m) => m.text),
	);
	expect(input.messages.filter((m) => m.content.includes("予定を相談している。"))).toHaveLength(1);
});
it("does not overwrite a summary when deletion changes its revision, or when inference fails", async () => {
	const batch = olderBatch(snapshot());
	const saveSummary = vi.fn();
	const memory: SessionConversationStore = Object.assign(
		Object.create(SessionConversationStore.prototype),
		{
			meta: () => ({ revision: batch.revision + 1, epoch: batch.epoch }),
			saveSummary,
		},
	);
	await memory.completeMemory(batch, "old");
	expect(saveSummary).not.toHaveBeenCalled();
	await expect(
		organizeMemory(batch, [], { generate: vi.fn().mockRejectedValue(new Error("budget")) }, now),
	).rejects.toThrow("budget");
	expect(batch.previousSummary).toBe("");
});
it("does not call the model for small histories", async () => {
	const enqueue = vi.fn();
	const sender = { reply: vi.fn() };
	const respond = createRespondToMention(sender, "family", { enqueue });
	await receiveConversation(
		store(),
		"family",
		respond,
		() => now,
	)({
		groupId: "family",
		chatType: "group",
		mentioned: true,
		text: "予定は？",
		eventId: "e",
		messageId: "m",
		occurredAt: now,
		replyToken: "token",
	});
	expect(enqueue).toHaveBeenCalledWith(
		expect.objectContaining({ memory: { messageId: "m", epoch: 0 }, text: "" }),
	);
	expect(sender.reply).not.toHaveBeenCalled();
});

it("reserves space for the latest question and quoted context before less relevant facts", () => {
	const source = snapshot();
	const facts = Array.from({ length: 20 }, (_, i) => ({
		text: "架空の記憶".repeat(15) + String(i),
	}));
	const input = buildContext(source, now, {
		profiles: [],
		facts,
		quotedBotMessage: "質問",
	});
	expect(JSON.parse(input.messages.at(-1)?.content ?? "{}").text).toBe(
		source.messages.at(-1)?.text,
	);
	const refs = JSON.parse(input.messages[0]?.content ?? "{}");
	expect(refs.facts.length).toBeLessThan(20);
	expect(refs.facts[0]).toEqual(facts[0]);
	expect(refs.quotedBotMessage).toBe("質問");
	expect(
		contextSize(input.system) + input.messages.reduce((n, m) => n + contextSize(m.content) + 32, 0),
	).toBeLessThanOrEqual(32_000);
	expect(facts).toHaveLength(20);
});

it("keeps the previous request and long assistant answer for a short follow-up under pressure", () => {
	const source = snapshot();
	const tail = source.messages.slice(-3);
	const [request, answer, latest] = tail;
	if (!request || !answer || !latest) throw Error();
	request.text = "架空の展示会について教えて";
	answer.role = "assistant";
	answer.speaker = "assistant";
	answer.text = `${"あ".repeat(1990)}通知しましょうか？`;
	latest.text = "お願い";
	source.threadSummary = "要約".repeat(5000);
	const input = buildContext(source, now, { profiles: ["人".repeat(10000)], facts: [] });
	expect(input.messages.slice(-3).map((m) => JSON.parse(m.content).text)).toEqual(
		tail.map((m) => m.text),
	);
	expect(input.messages.at(-2)?.role).toBe("assistant");
	expect(contextSize(JSON.stringify(input))).toBeLessThanOrEqual(32_000);
});

it("pins a quoted bot turn once, even before a full history, without mistaking user text for it", () => {
	const source = snapshot();
	const original = source.messages[0];
	const copy = source.messages[1];
	if (!original || !copy) throw Error();
	original.text = `${"架空の案".repeat(300)}末尾の質問`;
	original.role = "assistant";
	original.speaker = "assistant";
	copy.text = original.text;
	for (const m of source.messages.slice(2, -1)) m.text = "話".repeat(2000);
	const input = buildContext(source, now, {
		profiles: [],
		facts: [],
		quotedBotMessage: original.text,
	});
	const matches = input.messages.filter((m) => m.content.includes("末尾の質問"));
	expect(matches).toHaveLength(1);
	expect(matches[0]?.role).toBe("assistant");
	expect(JSON.parse(matches[0]?.content ?? "{}").quotedBotMessage).toBe(true);
	expect(contextSize(JSON.stringify(input))).toBeLessThanOrEqual(32_000);
});

it("retains a long quote outside the loaded topic even when the profile cannot fit", () => {
	const source = snapshot();
	const quote = `${"例".repeat(1900)}引用元の末尾`;
	const input = buildContext(source, now, {
		profiles: ["人".repeat(12000)],
		facts: [],
		quotedBotMessage: quote,
	});
	expect(JSON.parse(input.messages[0]?.content ?? "{}").quotedBotMessage).toBe(quote);
	expect(contextSize(JSON.stringify(input))).toBeLessThanOrEqual(32_000);
});
it("keeps the end of the last answer in link and source context without repeating the request or quote", () => {
	const source = snapshot();
	const answer = source.messages.at(-2);
	if (!answer) throw Error();
	answer.role = "assistant";
	answer.text = `${"あ".repeat(1500)}候補はどちら？`;
	const plain = recentContext(source);
	expect(plain).toContain("候補はどちら？");
	expect(plain).toContain("予定0");
	expect(contextSize(plain)).toBeLessThanOrEqual(32_000);
	expect(plain).not.toContain("予定7");
	const quoted = recentContext(source, answer.text);
	expect(quoted.split("候補はどちら？")).toHaveLength(2);
	expect(JSON.parse(quoted).quotedBotMessage).toBe(answer.text);
});

it("accounts for tool instructions, space names and complete job rows within the same window", () => {
	const source = snapshot();
	const current = source.messages.at(-1);
	if (!current) throw Error();
	current.text = "資料の進み具合は？";
	const input = buildContext(
		source,
		now,
		{ profiles: [], facts: [] },
		{
			instructions: ["ツール説明".repeat(250)],
			spaces: ["資料集"],
			jobs: Array.from({ length: 10 }, (_, i) => ({ id: i, last: "架空".repeat(400) })),
		},
	);
	expect(contextSize(JSON.stringify(input))).toBeLessThanOrEqual(32000);
	expect(input.system).toContain("ツール説明");
	expect(input.messages.at(-1)?.content).toContain(current.text);
	expect(input.messages.some((m) => m.content.includes("資料集"))).toBe(true);
	const progress =
		input.messages.find((m) => m.content.includes("同じ話題の調査状況"))?.content ?? "";
	const rows = JSON.parse(progress.slice(progress.indexOf("[")));
	expect(rows[0].id).toBe(0);
	expect(rows.length).toBeLessThan(10);
});
