import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, it, vi } from "vitest";
import { conversationTools } from "../../src/application/agent/conversation-tools";
import { buildContext } from "../../src/application/conversation/build-context";
import { organizeMemory } from "../../src/application/memory/organize-memory";
import { threadCommand } from "../../src/application/threads/manage-threads";
import { acceptTurn } from "../../src/bootstrap/accept-turn";
import type { FamilyConversationAgent } from "../../src/bootstrap/family-conversation-agent";
import { createGeminiToolAgent } from "../../src/infrastructure/ai/gemini-text-generator";
import { FamilyDeliveries } from "../../src/infrastructure/memory/delivery-log";
import { SessionConversationStore } from "../../src/infrastructure/memory/session-conversation-store";
import { conversationLog } from "../../src/infrastructure/observability/diagnostics";
import { decision, modelText } from "./gemini-fixtures";

const day = 86400000;
const now = Date.now() - 1000;
const ns = (env as unknown as { CONVERSATIONS: DurableObjectNamespace<FamilyConversationAgent> })
	.CONVERSATIONS;
const stub = () => ns.get(ns.idFromName(crypto.randomUUID()));
async function add(
	store: SessionConversationStore,
	id: string,
	at: number,
	text: string,
	thread?: string,
) {
	await store.append(
		{
			id,
			occurredAt: at,
			day: new Date(at + 9 * 3600000).toISOString().slice(0, 10),
			role: "user",
			speaker: "person",
			text,
		},
		id,
		now,
	);
	if (thread) store.threads.link(id, thread);
}
it("migrates prior links once, isolates topics, resumes an archived topic after raw expiry and expires at 180 days", async () => {
	await runInDurableObject(stub(), async (instance, state) => {
		const sql = state.storage.sql;
		const old = new SessionConversationStore(sql, instance.sessions);
		sql.exec("DELETE FROM schema_steps WHERE name='thread-sources'");
		await add(old, "legacy", now - day, "架空の灯台");
		sql.exec("INSERT INTO thread_members VALUES('legacy','abcd1234',NULL,NULL)");
		sql.exec("INSERT INTO memory_processed VALUES('legacy',?)", now - day);
		const store = new SessionConversationStore(sql, instance.sessions);
		const index = store.threads;
		expect(index.sources("abcd1234")).toEqual(["legacy"]);
		expect(
			sql.exec("SELECT name FROM schema_steps WHERE name='thread-sources'").toArray(),
		).toHaveLength(1);
		expect(
			new SessionConversationStore(sql, instance.sessions).threads.sources("abcd1234"),
		).toEqual(["legacy"]);
		for (let i = 0; i < 6; i++) await add(store, `other${i}`, now - 100 + i, "別件", `other${i}`);
		const token = store.claimMemory(now, true);
		const batch = await store.memoryBatch(token ?? "", now);
		if (!batch) throw Error("Missing batch");
		expect(batch.messages.map((m) => m.id)).toEqual(["legacy"]);
		expect(batch.summaryOnly).toBe(true);
		const generate = vi.fn().mockResolvedValue(
			JSON.stringify({
				title: "灯台",
				status: "waiting",
				summary: "灯台の予約待ち",
				updates: [{ key: "ignored" }],
				retire: [],
			}),
		);
		const result = await organizeMemory(batch, [], { generate }, now);
		expect(result.updates).toEqual([]);
		await store.completeMemory(batch, result.summary, result.topic);
		expect((await store.memoryBatch(token ?? "", now))?.thread).toBe("other0");
		expect(index.get("abcd1234")?.status).toBe("waiting");
		expect(index.recent(now)).not.toContain("abcd1234");
		expect((await store.threadCandidates(now, "灯台の続き")).at(0)?.summary).toBe("灯台の予約待ち");
		const reloaded = new SessionConversationStore(sql, instance.sessions);
		expect(reloaded.threads.get("abcd1234")?.summary).toBe("灯台の予約待ち");
		await store.prune(now + 31 * day);
		expect(await store.threadHistory("abcd1234", now)).toEqual([]);
		expect(index.get("abcd1234")?.status).toBe("archived");
		const at = now + 32 * day;
		await store.append(
			{
				id: "again",
				occurredAt: at,
				role: "user",
				text: "灯台は？",
				day: new Date(at).toISOString().slice(0, 10),
				speaker: "person",
			},
			"again",
			at,
		);
		index.link("again", "abcd1234");
		expect(index.get("abcd1234")?.status).toBe("active");
		expect(index.summaryBefore("abcd1234", at)).toContain("予約待ち");
		await store.prune(at + 180 * day + 1);
		expect(index.get("abcd1234")).toBeUndefined();
		expect(index.sources("abcd1234")).toEqual([]);
	});
});
it("invalidates summaries on unsend after raw expiry, rejects stale deletes and retains unrelated history", async () => {
	await runInDurableObject(stub(), async (instance, state) => {
		const store = new SessionConversationStore(state.storage.sql, instance.sessions);
		const topics = store.threads;
		const id = "abcd1234-1111";
		await add(store, "a", now - 3, "架空の遠足", id);
		topics.organize(id, "遠足の記録", "遠足", "resolved", now - 3);
		const proposal = threadCommand("話題削除 #abcd1234", topics);
		expect(proposal?.text).toContain("遠足の記録");
		await add(store, "b", now - 2, "延期", id);
		await add(store, "c", now - 1, "図書館", "00000000");
		expect(await store.deleteThread(id, proposal?.target?.version ?? 0, now)).toBe(false);
		await store.prune(now + 31 * day);
		await store.forget("a", now + 31 * day);
		expect(topics.list("遠足", 5)).toEqual([]);
		expect(await store.deleteThread(id, topics.get(id)?.version ?? 0, now + 31 * day)).toBe(true);
		expect(store.pendingMemoryDeletions()).toContain("topic:b");
		expect(topics.get(id)).toBeUndefined();
		expect(topics.get("00000000")).toBeDefined();
		await store.reset("reset", now + 31 * day, now + 31 * day);
		expect(topics.list("", 5)).toEqual([]);
	});
});
it("searches only prior texts and uses bounded read-only history rounds", async () => {
	await runInDurableObject(stub(), async (instance, state) => {
		const store = new SessionConversationStore(state.storage.sql, instance.sessions);
		await add(store, "a", now - day, "架空の灯台まで徒歩", "abcd1234");
		store.threads.organize("abcd1234", "灯台へ", "灯台", "active", now - day);
		await add(store, "b", now - 3, "別の会話", "other");
		await add(store, "q", now, "灯台の話は？", "abcd1234");
		const tools = conversationTools(store, now);
		const read = tools.find((t) => t.name === "search_conversations");
		if (!read) throw Error();
		await expect(read.read({ query: "灯台", limit: 11 })).rejects.toThrow();
		await expect(read.read({ query: "灯台", group: "other" })).rejects.toThrow();
		expect(await read.read({ query: "灯台", speaker: "someone" })).toBe("[]");
		const date = new Date(now - day + 9 * 3600000).toISOString().slice(0, 10);
		expect(JSON.parse(await read.read({ query: "灯台", from: date, to: date }))).toHaveLength(1);
		const turn = (part: unknown) =>
			Response.json({
				candidates: [{ finishReason: "STOP", content: { role: "model", parts: [part] } }],
			});
		const run = vi.fn();
		for (const [name, args] of [
			["search_threads", { query: "灯台" }],
			["get_thread", { thread: "abcd1234" }],
			["search_conversations", { query: "灯台" }],
		])
			run.mockResolvedValueOnce(turn({ functionCall: { name, args } }));
		run.mockResolvedValueOnce(turn({ text: "徒歩です" }));
		const agent = createGeminiToolAgent(
			{ gateway: () => ({ run }) } as unknown as Ai,
			"test",
			undefined,
			5000,
		);
		expect(
			await agent({ system: "test", messages: [] }, tools, [
				{ name: "write", description: "test" },
			]),
		).toEqual({
			text: "徒歩です",
		});
		expect(JSON.stringify(run.mock.calls[1]?.[0].query.tools)).not.toContain("write");
		const last = run.mock.calls[3]?.[0].query;
		expect(last.tools).toBeUndefined();
		const body = JSON.stringify(last.contents);
		expect(body).toContain("灯台まで徒歩");
		expect(body).not.toMatch(/別の会話|灯台の話は/);
		expect(
			await store.deleteThread("abcd1234", store.threads.get("abcd1234")?.version ?? 0, now),
		).toBe(true);
		expect(await read.read({ query: "灯台" })).toBe("[]");
		expect(await read.read({ query: "別の会話" })).toContain("別の会話");
	});
});
it("keeps a topic summary and latest question under context pressure", () => {
	const messages = Array.from({ length: 24 }, (_, i) => ({
		id: String(i),
		day: "2026-01-01",
		occurredAt: i,
		speaker: "a",
		role: "user" as const,
		text: "あ".repeat(600) + i,
	}));
	const input = buildContext({ messages, threadSummary: "旅行の条件", revision: 0, epoch: 0 }, now);
	expect(input.messages[0]?.content).toContain("旅行の条件");
	expect(input.messages.at(-1)?.content).toContain("あ23");
	expect(input.messages.length).toBeLessThan(24);
});
it("ignores a malformed status and never commits a summary after an unsend", async () => {
	await runInDurableObject(stub(), async (instance, state) => {
		const store = new SessionConversationStore(state.storage.sql, instance.sessions);
		await add(store, "first", now - 100, "海の話", "topic");
		await add(store, "second", now - 50, "追加", "topic");
		const token = store.claimMemory(now, true);
		const batch = await store.memoryBatch(token ?? "", now);
		if (!batch) throw Error("No batch");
		expect(batch.summaryOnly).toBe(false);
		const generate = vi
			.fn()
			.mockResolvedValue(
				JSON.stringify({ title: "海", status: "archived", updates: [], retire: [], summary: "海" }),
			);
		await expect(organizeMemory(batch, [], { generate }, now)).rejects.toThrow("Invalid thread");
		await store.forget("first", now);
		expect(store.memoryLeaseValid(token ?? "", now)).toBe(false);
		await store.completeMemory(batch, "取消前の内容", { title: "海", status: "active" });
		expect(store.threads.get("topic")?.summary).toBe("");
	});
});

it("routes an old sixth topic by summary even when all original messages have expired", async () => {
	await runInDurableObject(stub(), async (instance, state) => {
		const store = new SessionConversationStore(state.storage.sql, instance.sessions);
		const at = now - 29 * day;
		await add(store, "legacy", at, "架空の宿", "trip");
		store.threads.organize("trip", "星空観察は山小屋で", "星空観察", "resolved", at);
		const later = now + 2 * day;
		await store.prune(later);
		for (let i = 0; i < 6; i++) await add(store, `book${i}`, now - 100 + i, "読書会", `book${i}`);
		const reference = await store.append(
			{
				id: "question",
				role: "user",
				text: "星空観察の件は？",
				speaker: "another",
				day: new Date(later).toISOString().slice(0, 10),
				occurredAt: later,
			},
			"question",
			later,
		);
		if (!reference) throw Error("missing reference");
		const snapshot = await store.snapshot(reference, later);
		if (!snapshot) throw Error("missing snapshot");
		const run = vi.fn().mockResolvedValue(decision("t0", false, "continuation"));
		const routed = await acceptTurn(
			{ AI_GATEWAY_ID: "test", AI: { gateway: () => ({ run }) } as unknown as Ai },
			store,
			{ eventId: "e", groupId: "g", text: "", replyToken: "token", receivedAt: later },
			snapshot,
			(fn) => fn(),
			conversationLog(),
		);
		expect(routed?.thread).toBe("trip");
		expect(store.threads.get("trip")?.status).toBe("active");
		expect(routed?.snapshot.threadSummary).toBe("星空観察は山小屋で");
		expect(routed?.snapshot.messages.map((m) => m.id)).toEqual(["question"]);
		expect(JSON.stringify(run.mock.calls[0]?.[0].query)).not.toContain("架空の宿");
	});
});

it("ends repeated history reads without replaying them or offering writes", async () => {
	const read = vi.fn(async () => "[]");
	const lookup = (args: unknown) =>
		Response.json({
			candidates: [
				{
					finishReason: "STOP",
					content: {
						role: "model",
						parts: [{ functionCall: { name: "search_conversations", args } }],
					},
				},
			],
		});
	const run = vi
		.fn()
		.mockResolvedValueOnce(lookup({ query: "星", limit: 2 }))
		.mockResolvedValueOnce(lookup({ limit: 2, query: "星" }))
		.mockResolvedValueOnce(modelText("見つかりません"));
	const agent = createGeminiToolAgent(
		{ gateway: () => ({ run }) } as unknown as Ai,
		"test",
		undefined,
		5000,
	);
	expect(
		await agent(
			{ system: "test", messages: [] },
			[
				{
					name: "search_conversations",
					description: "test",
					parametersJsonSchema: { type: "object" },
					read,
				},
			],
			[{ name: "write", description: "test" }],
		),
	).toEqual({ text: "見つかりません" });
	expect(read).toHaveBeenCalledOnce();
	expect(run).toHaveBeenCalledTimes(3);
	expect(run.mock.calls[2]?.[0].query.tools).toBeUndefined();
});

it("allows distinct parallel history queries and keeps subsequent calls read-only", async () => {
	const read = vi.fn(async () => "[]");
	const run = vi
		.fn()
		.mockResolvedValueOnce(
			Response.json({
				candidates: [
					{
						finishReason: "STOP",
						content: {
							role: "model",
							parts: ["映画", "劇場"].map((query) => ({
								functionCall: { name: "search_conversations", args: { query } },
							})),
						},
					},
				],
			}),
		)
		.mockResolvedValueOnce(
			Response.json({
				candidates: [{ finishReason: "STOP", content: { parts: [{ text: "見つかりません" }] } }],
			}),
		);
	const agent = createGeminiToolAgent(
		{ gateway: () => ({ run }) } as unknown as Ai,
		"test",
		undefined,
		5000,
	);
	expect(
		await agent(
			{ system: "test", messages: [] },
			[
				{
					name: "search_conversations",
					description: "test",
					parametersJsonSchema: { type: "object" },
					read,
				},
			],
			[{ name: "write", description: "test" }],
		),
	).toEqual({ text: "見つかりません" });
	expect(read).toHaveBeenCalledTimes(2);
	expect(JSON.stringify(run.mock.calls[1]?.[0].query.tools)).not.toContain("write");
});

it("reassigns an initial topic after reading a month-retained original outside the latest 24 messages", async () => {
	await runInDurableObject(stub(), async (instance, state) => {
		const store = new SessionConversationStore(state.storage.sql, instance.sessions);
		await add(store, "old", now - 20 * day, "架空の天文台は17時開館", "sky");
		for (let i = 0; i < 25; i++) await add(store, `star${i}`, now - day + i, `星の話${i}`, "sky");
		await add(store, "other", now - 100, "無関係な料理", "food");
		const ref = await store.append(
			{
				id: "request",
				role: "user",
				speaker: "x",
				text: "観測に間に合う出発時刻は？",
				day: new Date(now).toISOString().slice(0, 10),
				occurredAt: now,
			},
			"request",
			now,
		);
		if (!ref) throw Error();
		const snapshot = await store.snapshot(ref, now);
		if (!snapshot) throw Error();
		const hits = await store.originals({ query: ["星の話", "天文台", "17時"], limit: 2 }, now);
		expect(hits.map((m) => m.id)).toEqual(["star24", "old", "star23"]);
		const initial = (await decision("t0", false, "continuation").json()) as {
			answers: Record<string, unknown>;
		};
		initial.answers.needs_history = { noul: 1, confidence: 1 };
		const run = vi
			.fn()
			.mockResolvedValueOnce(Response.json(initial))
			.mockResolvedValueOnce(modelText("観測\n天文台\n17時"))
			.mockResolvedValueOnce(decision("t0", false, "continuation"));
		const routed = await acceptTurn(
			{ AI_GATEWAY_ID: "test", AI: { gateway: () => ({ run }) } as unknown as Ai },
			store,
			{ eventId: "e", groupId: "g", text: "", replyToken: "token", receivedAt: now },
			snapshot,
			(fn) => fn(),
			conversationLog(),
		);
		expect(run).toHaveBeenCalledTimes(3);
		expect(JSON.stringify(run.mock.calls[0]?.[0].query)).not.toContain("17時開館");
		expect(JSON.stringify(run.mock.calls[2]?.[0].query)).toContain("17時開館");
		expect(routed?.snapshot.messages.filter((m) => m.id === "old")).toHaveLength(1);
		expect(routed?.thread).toBe("sky");
		expect(store.threads.anchor("request")).toBe("sky");
		expect(routed?.requireApproval).toBe(true);
		expect(routed?.snapshot.messages.at(-2)?.text).toContain("17時開館");
		expect(routed?.snapshot.messages.some((m) => m.id === "other")).toBe(false);
	});
});

it("retains both speakers beyond 24 short turns and includes them in the summary batch", async () => {
	await runInDurableObject(stub(), async (instance, state) => {
		const store = new SessionConversationStore(state.storage.sql, instance.sessions);
		const thread = crypto.randomUUID();
		for (let i = 0; i < 15; i++) {
			await add(store, `user-${i}`, now - 100 + i * 2, `質問${i}`, thread);
			await store.appendAssistant(`answer-${i}`, `回答${i}`, now - 99 + i * 2, `line-${i}`, thread);
		}
		const history = await store.threadHistory(thread, now);
		expect(history).toHaveLength(30);
		expect(history[1]).toMatchObject({ role: "assistant", text: "回答0" });
		const token = store.claimMemory(now, true);
		const batch = await store.memoryBatch(token ?? "", now);
		expect(batch?.messages.map((m) => m.role)).toEqual(history.map((m) => m.role));
		expect(batch?.thread).toBe(thread);
		expect(buildContext({ messages: history, epoch: 0, revision: 0 }, now).messages).toHaveLength(
			30,
		);
	});
});
it("an unsend removes later replies from the affected topic and keeps other bot replies through pruning", async () => {
	await runInDurableObject(stub(), async (instance, state) => {
		const store = new SessionConversationStore(state.storage.sql, instance.sessions);
		await store.appendAssistant("earlier", "先の回答", now - 6, "prior", "one");
		await add(store, "source", now - 5, "取消対象", "one");
		await store.appendAssistant("derived", "取消対象への回答", now - 4, "sent", "one");
		await store.appendAssistant("independent", "別の話題の通知", now - 3, "other", "two");
		await store.forget("source", now);
		await store.prune(now + 100);
		expect(store.outgoing("sent", now)).toBeUndefined();
		expect(store.outgoing("other", now)).toBe("別の話題の通知");
		expect((await store.threadHistory("one", now)).map((m) => m.id)).toEqual(["earlier"]);
		expect((await store.threadHistory("two", now)).map((m) => m.id)).toEqual(["independent"]);
	});
});

it("records a command and the delivered reply in the same thread, without logging failed sends", async () => {
	await runInDurableObject(stub(), async (instance, state) => {
		const store = new SessionConversationStore(state.storage.sql, instance.sessions);
		Object.defineProperty(instance, "env", {
			configurable: true,
			value: { LINE_ALLOWED_GROUP_ID: "group", LINE_CHANNEL_ACCESS_TOKEN: "test" },
		});
		const original = globalThis.fetch;
		const message = {
			chatType: "group" as const,
			groupId: "group",
			speaker: "person",
			mentioned: true,
			text: "ping",
			eventId: "event",
			messageId: "input",
			occurredAt: Date.now(),
			replyToken: "test",
		};
		try {
			globalThis.fetch = async () => Response.json({ sentMessages: [{ id: "sent" }] });
			await instance.receive(message);
			const topic = store.threads.anchor("sent");
			if (!topic) throw Error("Missing reply");
			expect(store.threads.anchor("input")).toBe(topic);
			expect(
				(await store.threadHistory(topic, Date.now() + 100)).map((m) => [m.role, m.text]),
			).toEqual([
				["user", "ping"],
				["assistant", "pong"],
			]);
			globalThis.fetch = async () => new Response(null, { status: 500 });
			await expect(
				instance.receive({ ...message, eventId: "failed", messageId: "other" }),
			).rejects.toThrow();
			expect(
				state.storage.sql.exec("SELECT id FROM family_messages WHERE role='assistant'").toArray(),
			).toEqual([{ id: "answer:event" }]);
		} finally {
			globalThis.fetch = original;
		}
	});
});

it("only anchors a continuation to the actual reply in the same thread", async () => {
	await runInDurableObject(stub(), async (instance, state) => {
		const store = new SessionConversationStore(state.storage.sql, instance.sessions);
		await add(store, "q", now - 4, "架空の質問", "topic");
		await add(store, "other", now - 3, "別の質問", "topic");
		await store.appendAssistant("answer:q", "回答", now - 2, "bot", "topic");
		await store.appendAssistant("answer:other", "別件", now - 1, "bot2", "different");
		expect(store.threads.replyThread("q", "answer:q")).toBe("topic");
		expect(store.threads.replyThread("other", "answer:q")).toBeUndefined();
		expect(store.threads.replyThread("other", "answer:other")).toBeUndefined();
	});
});
it("keeps a next step anchored to a user through a bot push and drops it on unsend", async () => {
	await runInDurableObject(stub(), async (instance, state) => {
		const store = new SessionConversationStore(state.storage.sql, instance.sessions);
		const thread = "topic";
		await add(store, "user", now - 1000, "宿を予約しなきゃ。宿の資料も直したい", thread);
		const token = store.claimMemory(now, true) ?? "";
		const batch = await store.memoryBatch(token, now);
		if (!batch) throw Error();
		const nextAction = {
			source: "user",
			action: "宿を予約する",
			owner: "person",
			revisitAt: null,
			revisionTitle: "宿の資料",
		};
		const result = await organizeMemory(
			batch,
			[],
			{
				generate: async () =>
					JSON.stringify({
						summary: "宿の相談",
						title: "旅行",
						status: "active",
						updates: [],
						retire: [],
						nextAction,
					}),
			},
			now,
		);
		await store.completeMemory(batch, result.summary, result.topic);
		const [action] = store.threads.openActions(now);
		expect(action).toMatchObject({ ...nextAction, thread });
		if (!action) throw Error("missing action");
		store.threads.observeAction(action, "ref", "moment");
		expect(store.threads.openActions(now)).toMatchObject([{ occurrenceRef: "ref" }]);
		await store.appendAssistant("push:1", "相談しましょう", now, "1", thread);
		expect(store.threads.openActions(now)).toHaveLength(1);
		const bot = await store.memoryBatch(token, now);
		expect(bot?.previousAction).toEqual(nextAction);
		if (!bot) throw Error();
		const botOnly = await organizeMemory(
			bot,
			[],
			{
				generate: async () =>
					JSON.stringify({
						title: "旅行",
						summary: "提案",
						status: "resolved",
						updates: [],
						retire: [],
					}),
			},
			now,
		);
		await store.completeMemory(bot, botOnly.summary, botOnly.topic);
		expect(store.threads.openActions(now)).toHaveLength(1);
		store.threads.organize(thread, "過去", "旅行", "resolved", now - 2000, null);
		expect(store.threads.openActions(now)).toHaveLength(1);
		await add(store, "later", now + 1, "予約した", thread);
		expect(store.threads.openActions(now + 1)).toHaveLength(0);
		await store.forget("later", now + 2);
		expect(store.threads.action(thread)).toBeUndefined();
		await store.forget("user", now + 3);
		expect(store.threads.openActions(now + 3)).toHaveLength(0);
	});
});
it("a late older request cannot revive a completed next step", async () => {
	await runInDurableObject(stub(), async (instance, state) => {
		const store = new SessionConversationStore(state.storage.sql, instance.sessions);
		await add(store, "finished", now - 1, "予約したよ", "t");
		const firstToken = store.claimMemory(now, true) ?? "";
		const first = await store.memoryBatch(firstToken, now);
		if (!first) throw Error();
		await store.completeMemory(first, "完了", { title: "旅行", status: "resolved" });
		store.releaseMemory(firstToken);
		await add(store, "old", now - 10000, "予約しよう", "t");
		const late = await store.memoryBatch(store.claimMemory(now, true) ?? "", now);
		if (!late) throw Error();
		await store.completeMemory(late, "予定", {
			title: "旅行",
			status: "waiting",
			nextAction: { source: "old", action: "予約", owner: null, revisitAt: null },
		});
		expect(store.threads.openActions(now)).toEqual([]);
	});
});

it("keeps conversations available when a prior thread mapping conflicts and retries after correction", async () => {
	await runInDurableObject(stub(), async (instance, state) => {
		const sql = state.storage.sql;
		const open = () => new SessionConversationStore(sql, instance.sessions);
		const store = open();
		await add(store, "old", now - 1000, "架空の記録", "original");
		sql.exec("UPDATE thread_members SET thread='other' WHERE message_id='old'");
		sql.exec("DELETE FROM schema_steps WHERE name='thread-sources'");
		const resumed = open();
		expect(resumed.threads.sources("original")).toEqual(["old"]);
		expect(sql.exec("SELECT name FROM schema_steps WHERE name='thread-sources'").toArray()).toEqual(
			[],
		);
		await add(resumed, "fresh", now, "続き", "current");
		expect(resumed.threads.sources("current")).toEqual(["fresh"]);
		sql.exec("UPDATE thread_members SET thread='original' WHERE message_id='old'");
		expect(open().threads.sources("original")).toEqual(["old"]);
		expect(
			sql.exec("SELECT name FROM schema_steps WHERE name='thread-sources'").toArray(),
		).toHaveLength(1);
	});
});
it("never recreates a removed source from a surviving reply anchor after migration", async () => {
	await runInDurableObject(stub(), async (instance, state) => {
		const sql = state.storage.sql;
		const store = new SessionConversationStore(sql, instance.sessions);
		await add(store, "anchor", now, "架空の資料", "topic");
		expect(store.threads.sources("topic")).toEqual(["anchor"]);
		sql.exec("DELETE FROM thread_sources WHERE message_id='anchor'");
		expect(
			sql.exec("SELECT thread FROM thread_members WHERE message_id='anchor'").one().thread,
		).toBe("topic");
		const reopened = new SessionConversationStore(sql, instance.sessions);
		expect(reopened.threads.sources("topic")).toEqual([]);
	});
});

it("joins one memory judgment to a completed turn without turning uncertainty or family chatter into a miss", async () => {
	await runInDurableObject(stub(), async (instance, state) => {
		const store = new SessionConversationStore(state.storage.sql, instance.sessions);
		await store.appendAssistant("proof", "架空の回答", now - 101, "line", "thread");
		const ids = [
			"silence",
			"plain",
			"pending",
			"question",
			"unknown",
			"rejected",
			"unrelated",
			"registered",
			"unavailable",
		];
		for (const [i, id] of ids.entries()) {
			await add(store, id, now - 100 + i, "通知して", "thread");
			const observe = id === "silence" || id === "unrelated";
			store.reviews.start(
				id,
				observe ? "observe" : id === "unavailable" ? "unavailable" : "respond",
				id === "unrelated" ? "passive" : observe ? "continuation" : "direct",
				true,
				id === "silence" ? "proof" : undefined,
			);
			if (observe || id === "pending") continue;
			if (id === "registered" || id === "rejected") store.reviews.registration(id, id);
			store.reviews.sending(id);
			if (id !== "unknown") store.reviews.accepted(id, id === "question", true);
		}
		const token = store.claimMemory(now, true);
		const batch = await store.memoryBatch(token ?? "", now);
		if (!batch) throw Error("expected memory batch");
		const generate = vi.fn().mockResolvedValue(
			JSON.stringify({
				title: "予定",
				summary: "通知を相談",
				status: "waiting",
				updates: [],
				retire: [],
				reviews: ids.slice(-8).map((source) => ({ source, expected: "once" })),
			}),
		);
		const result = await organizeMemory(batch, [], { generate }, now);
		expect(generate).toHaveBeenCalledOnce();
		await store.completeMemory(batch, result.summary, result.topic, result.reviews);
		expect(store.reviews.stats(now)).toMatchObject({
			requests: 8,
			missed: 1,
			silent: 0,
			plain: 1,
			uncertain: 1,
			pending: 1,
		});
		store.reviews.classify([
			{ source: "silence", expected: "once" },
			{ source: "plain", expected: "other" },
		]);
		expect(store.reviews.stats(now)).toMatchObject({
			requests: 9,
			missed: 2,
			silent: 1,
			plain: 1,
			uncertain: 1,
			pending: 0,
		});
		await store.forget("proof", now);
		expect(store.reviews.stats(now)).toMatchObject({ requests: 9, missed: 1, silent: 0, plain: 1 });
		expect(store.reviews.stats(now + 30 * day)).toMatchObject({ requests: 0, missed: 0 });
		await store.prune(now + 31 * day);
		expect(store.reviews.stats(now)).toMatchObject({
			requests: 0,
			missed: 0,
			uncertain: 0,
			pending: 0,
		});
	});
});

it("attributes only sent confirmations and their quoted replies, including after a snooze", async () => {
	await runInDurableObject(stub(), async (instance, state) => {
		const sql = state.storage.sql;
		const store = new SessionConversationStore(sql, instance.sessions);
		const log = new FamilyDeliveries(sql);
		const start = now - 5 * 3700000;
		await add(store, "request", start, "通知して", "topic");
		store.reviews.start("request", "observe", "direct", true);
		store.reviews.classify([{ source: "request", expected: "once" }]);
		for (const [i, key] of ["first", "second", "ordinary", "reserved"].entries()) {
			const at = start + (i + 1) * 3700000;
			const slot = { kind: "extra" as const, day: "2031-01-01", key };
			expect(log.reserve(slot, at, i < 2 ? "fingerprint" : key)).toBe(true);
			await store.appendAssistant(key, "提案", at, key, "topic", undefined, true);
			if (key !== "ordinary") store.reviews.confirmation("request", key, key);
			if (key === "reserved") continue;
			log.sent(slot);
			expect(log.react(key, i === 0 ? "later" : "helpful", at)).toBe(true);
		}
		const end = start + 5 * 3700000;
		for (const [id, quote] of [
			["yes", "first"],
			["thanks", "first"],
			["unrelated", "ordinary"],
			["unconfirmed", "reserved"],
			["other-thread", "second"],
			["nearby", undefined],
		] as const) {
			await add(store, id, end, "お願い", id === "other-thread" ? "different" : "topic");
			store.reviews.start(id, "respond", "direct", false, undefined, quote);
			if (id !== "thanks") store.reviews.registration(id, "registered");
		}
		const reopened = new SessionConversationStore(sql, instance.sessions);
		expect(reopened.reviews.stats(end)).toEqual({
			requests: 1,
			missed: 1,
			silent: 1,
			plain: 0,
			pending: 0,
			uncertain: 0,
			confirmations: 2,
			later: 1,
			helpful: 1,
			dismiss: 0,
			quoted: 2,
			registered: 1,
		});
		store.reviews.registration("thanks", "unknown");
		store.reviews.sending("thanks");
		expect(store.reviews.stats(end)).toMatchObject({ uncertain: 1, registered: 1 });
		await store.forget("yes", end);
		expect(store.reviews.stats(end)).toMatchObject({ confirmations: 2, quoted: 1, registered: 0 });
		await store.forget("second", end);
		expect(store.reviews.stats(end)).toMatchObject({ confirmations: 1, later: 1, helpful: 0 });
		await store.forget("first", end);
		expect(store.reviews.stats(end)).toMatchObject({ confirmations: 0, uncertain: 0, quoted: 0 });
		await store.reset("reset", end + 1, end + 1);
		expect(store.reviews.stats(end + 1)).toMatchObject({
			requests: 0,
			confirmations: 0,
			quoted: 0,
		});
	});
});

import { TurnUsage } from "../../src/infrastructure/ai/turn-usage";

it("attributes one outcome per original request to the running release, including after snoozes and deletion", async () => {
	await runInDurableObject(stub(), async (instance, state) => {
		const sql = state.storage.sql;
		const store = new SessionConversationStore(sql, instance.sessions);
		const log = new FamilyDeliveries(sql);
		const old = crypto.randomUUID();
		const active = crypto.randomUUID();
		for (const [id, version] of [
			["legacy", undefined],
			["first", old],
			["plain", active],
			["pending", active],
			["unknown", active],
			["passive", active],
		] as const) {
			await add(store, id, now - (version === old ? 2 : 1) * day, "架空の秘密を通知して", id);
			store.reviews.start(
				id,
				id === "plain" || id === "unknown" ? "respond" : "observe",
				id === "passive" ? "passive" : "direct",
				true,
				undefined,
				undefined,
				version,
			);
			if (id !== "pending") store.reviews.classify([{ source: id, expected: "once" }]);
		}
		store.reviews.sending("plain");
		store.reviews.accepted("plain", false, true);
		store.reviews.sending("unknown");
		store.reviews.start("first", "respond", "direct", true, undefined, undefined, active);
		const meter = new TurnUsage();
		meter.retries = 2;
		meter.recovered = 1;
		meter.calls = 2;
		meter.record("gemini-helium", { promptTokenCount: 100, candidatesTokenCount: 10 });
		store.reviews.usage("plain", active, meter);
		store.reviews.usage("plain", active, new TurnUsage());
		for (const [i, reaction] of (["later", "dismiss"] as const).entries()) {
			const at = now - 7200000 + i * 3600001;
			const slot = { key: reaction, day: "synthetic", kind: "extra" as const };
			expect(log.reserve(slot, at, "same")).toBe(true);
			await store.appendAssistant(reaction, "再確認", at, reaction, "first", undefined, true);
			store.reviews.confirmation("first", reaction, slot.key);
			log.sent(slot);
			expect(log.react(slot.key, reaction, at)).toBe(true);
		}
		const reopened = new SessionConversationStore(sql, instance.sessions).reviews;
		expect(reopened.comparison(now)).toBeNull();
		expect(reopened.comparison(now, "unknown")).toBeNull();
		expect(reopened.secretary(now)).toMatchObject({ retriedTurns: 1, recoveredTurns: 1 });
		const stats = reopened.comparison(now, active);
		expect(stats).toMatchObject({
			status: "small",
			previous: { release: old, evaluated: 1, missed: 1, confirmations: 2, dismissed: 1 },
			current: {
				release: active,
				evaluated: 1,
				missed: 1,
				pending: 1,
				unknown: 1,
				calls: 2,
				priced: 1,
				nanoUsd: 225000,
				unmetered: 2,
			},
		});
		expect(JSON.stringify(stats)).not.toMatch(/秘密|first|source|criteria/);
		const heavy = new TurnUsage();
		heavy.calls = 5;
		store.reviews.usage("unknown", active, heavy);
		store.reviews.usage("pending", active, new TurnUsage());
		expect(reopened.secretary(now)).toMatchObject({
			inferenceTurns: 2,
			inferenceCalls: 7,
			retryCalls: 2,
			heavyTurns: 1,
		});
		expect(reopened.comparison(now, crypto.randomUUID())?.current).toBeNull();
		sql.exec("UPDATE turn_reviews SET criteria='old' WHERE source='first'");
		expect(reopened.comparison(now, active)?.status).toBe("changed");
		await store.forget("first", now);
		expect(reopened.comparison(now, active)?.previous).toBeNull();
		expect(reopened.comparison(now + 31 * day, active)).toMatchObject({
			current: null,
			previous: null,
			status: "waiting",
		});
	});
});

it("compares requested capabilities with observed calls without reusing uncertain or revoked turns", async () => {
	await runInDurableObject(stub(), async (instance, state) => {
		const store = new SessionConversationStore(state.storage.sql, instance.sessions);
		const reviews = store.reviews;
		for (const id of [
			"plain",
			"read",
			"question",
			"misrouted",
			"uncertain",
			"failed",
			"called",
			"silent",
			"chat",
			"proof",
			"postback:choice",
			"postback:unsafe",
			"no-proof",
			"corrected",
		]) {
			await add(store, id, now - 200, "架空の条件", "topic");
			const observing = ["silent", "chat", "no-proof"].includes(id);
			reviews.start(
				id,
				observing ? "observe" : id === "read" ? "read" : "respond",
				id === "chat"
					? "passive"
					: id === "no-proof" || id === "postback:choice"
						? "continuation"
						: "direct",
				false,
				id === "postback:choice" ? "proof" : undefined,
			);
			if (id === "proof") continue;
			reviews.classify([
				{
					source: id,
					expected: id === "read" ? "calendar" : id === "postback:unsafe" ? "once" : "search",
				},
			]);
			if (observing) continue;
			reviews.sending(id);
			if (id !== "uncertain")
				reviews.accepted(
					id,
					id === "question" || id === "corrected",
					id !== "misrouted",
					id === "failed"
						? null
						: id === "called"
							? { search: 1 }
							: id === "misrouted"
								? { history: 1, search: 0 }
								: id === "read"
									? { calendar: 1 }
									: { search: 0 },
					id === "corrected",
				);
		}
		const reopened = new SessionConversationStore(state.storage.sql, instance.sessions).reviews;
		expect(reopened.areas(now)).toEqual([
			{ area: "search", label: "Web検索", handled: 1, unused: 4, silent: 1 },
			{ area: "calendar", label: "Googleカレンダー", handled: 1, unused: 0, silent: 0 },
		]);
		expect(reopened.stats(now)).toMatchObject({ requests: 0, missed: 0, pending: 0, uncertain: 0 });
		expect(await store.missedReminders(now)).toEqual([]);
		expect(JSON.stringify(reopened.areas(now))).not.toMatch(/架空|postback|topic/);
		await store.forget("proof", now);
		expect(reopened.areas(now)?.[0]?.unused).toBe(3);
		await store.forget("plain", now);
		expect(reopened.areas(now)?.[0]?.unused).toBe(2);
		expect(reopened.areas(now + 31 * day)).toEqual([]);
	});
});
it("orders simultaneous shares and follow-ups by insertion, independent of random ids", async () => {
	await runInDurableObject(stub(), async (instance, state) => {
		const store = new SessionConversationStore(state.storage.sql, instance.sessions);
		await add(store, "z", now, "リンク", "topic");
		await add(store, "a", now, "読んで", "topic");
		expect((await store.threadHistory("topic", now)).map((m) => m.id)).toEqual(["z", "a"]);
		await add(store, "after", now, "別のリンク", "topic");
		const snap = await store.snapshot({ messageId: "a", epoch: store.meta().epoch }, now);
		expect(snap?.messages.map((m) => m.id)).toEqual(["z", "a"]);
	});
});

it("indexes delivered same-topic references across restart, excludes uncertain sends and forgets removed roots", async () => {
	await runInDurableObject(stub(), async (instance, state) => {
		const sql = state.storage.sql;
		const store = new SessionConversationStore(sql, instance.sessions);
		for (let i = 0; i < 46; i++) {
			const source = String(i);
			await add(store, source, now - 200, "架空の月別集計", "first");
			const id = `answer:${source}`;
			sql.exec(
				"INSERT INTO family_messages VALUES(?,?,'2024-04-01',?,'assistant')",
				id,
				id,
				now - 100,
			);
			store.threads.link(id, i === 0 ? "different" : "first");
			sql.exec(
				"INSERT INTO turn_reviews(source,delivery,address,route,effect,asset_result) VALUES(?,?,'direct','read','other','available')",
				source,
				i === 1 ? "unknown" : "accepted",
			);
			sql.exec("INSERT INTO monthly_references VALUES(?,?,'2024-01','spending')", source, source);
		}
		sql.exec("DELETE FROM schema_steps WHERE name='delivered-targets-v1'");
		for (let restart = 0; restart < 2; restart++) {
			const next = new SessionConversationStore(sql, instance.sessions);
			expect(sql.exec("SELECT count(*) AS n FROM reply_targets").one().n).toBe(44);
			expect(next.reviews.targets("first", "answer:2")).toMatchObject([
				{ kind: "spending", month: "2024-01" },
			]);
			expect(next.reviews.targets("different", "answer:2")).toEqual([]);
		}
		const items = [
			{ position: 1, id: "a", version: 3 },
			{ position: 2, id: "b", version: 3 },
		];
		for (let restart = 0; restart < 2; restart++) {
			store.reviews.rememberTargets("answer:2", "2", new Set(["list_collections"]), false, items);
			const reader = new SessionConversationStore(sql, instance.sessions).reviews;
			expect(reader.order("first")).toEqual(items);
			expect(reader.order("first", "answer:2")).toEqual(items);
			expect(reader.order("first", "answer:3")).toEqual([]);
			expect(reader.order("different")).toEqual([]);
		}
		sql.exec("DELETE FROM family_messages WHERE id='2'");
		expect(store.reviews.targets("first", "answer:2")).toEqual([]);
		expect(store.reviews.order("first")).toEqual([]);
	});
});
