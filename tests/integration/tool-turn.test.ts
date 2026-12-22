import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, expect, it, vi } from "vitest";
import reminders from "../../migrations/0003_reminders.sql?raw";
import memory from "../../migrations/0005_long_term_memories.sql?raw";
import calendar from "../../migrations/0006_calendar_reminders.sql?raw";
import profiles from "../../migrations/0007_family_profiles.sql?raw";
import lists from "../../migrations/0008_family_lists.sql?raw";
import tasks from "../../migrations/0009_family_tasks.sql?raw";
import type { GenerationJob } from "../../src/application/ports/generation-queue";
import type { FamilyConversationAgent } from "../../src/bootstrap/family-conversation-agent";
import { planToolTurn } from "../../src/bootstrap/plan-tool-turn";
import { createFamilyLists } from "../../src/infrastructure/persistence/d1/family-lists";
import { createFamilyTasks } from "../../src/infrastructure/persistence/d1/family-tasks";
import { createLongTermMemory } from "../../src/infrastructure/persistence/d1/long-term-memory";
import { createReminderRepository } from "../../src/infrastructure/persistence/d1/reminders";
const { DB: db, CONVERSATIONS: ns } = env as unknown as {
	DB: D1Database;
	CONVERSATIONS: DurableObjectNamespace<FamilyConversationAgent>;
};
const group = `C${"a".repeat(32)}`;
const speaker = `U${"a".repeat(32)}`;
const at = `${new Date(Date.now() + 86400000 + 9 * 3600000).toISOString().slice(0, 16)}:00+09:00`;
const entry = { title: "架空の風船を準備する", kind: "weekly", at };
beforeAll(async () => {
	for (const sql of [reminders, memory, calendar, profiles, lists, tasks])
		await db.exec(sql.replace(/--[^\n]*/g, "").replace(/\n/g, " "));
});
function response(name: string, args: Record<string, unknown> = {}) {
	return Response.json({
		candidates: [
			{
				finishReason: "STOP",
				content: { role: "model", parts: [{ functionCall: { name, args } }] },
			},
		],
	});
}
async function withAgent(
	test: (
		instance: FamilyConversationAgent,
		run: ReturnType<typeof vi.fn>,
		send: (text: string) => Promise<void>,
		answers: string[],
	) => Promise<void>,
) {
	await runInDurableObject(ns.get(ns.idFromName(crypto.randomUUID())), async (instance) => {
		const queued: GenerationJob[] = [];
		const run = vi.fn();
		const original = globalThis.fetch;
		const answers: string[] = [];
		const ai = {
			gateway: () => ({
				run: (request: { endpoint: string }) =>
					request.endpoint === "v1beta/decisions"
						? Response.json({
								answers: {
									thread: { choice: "new", confidence: 1 },
									directed_to_bot: { noul: 1, confidence: 1 },
									schedule_read: { noul: 0, confidence: 1 },
									should_participate: { noul: 0, confidence: 1 },
								},
							})
						: run(request),
			}),
		};
		Object.defineProperty(instance, "env", {
			configurable: true,
			value: {
				DB: db,
				LINE_ALLOWED_GROUP_ID: group,
				AI: ai,
				AI_GATEWAY_ID: "test",
				CONVERSATION_THREADS: "true",
				JOBS_QUEUE: { send: async (job: GenerationJob) => queued.push(job) },
			},
		});
		globalThis.fetch = async (_url, init) => {
			answers.push(JSON.parse(String(init?.body)).messages[0].text);
			return Response.json({ sentMessages: [{ id: crypto.randomUUID() }] });
		};
		async function send(text: string) {
			const id = crypto.randomUUID();
			await instance.receive({
				groupId: group,
				chatType: "group",
				messageId: id,
				eventId: id,
				occurredAt: Date.now(),
				speaker,
				mentioned: true,
				text,
				replyToken: "r",
			});
			const job = queued.shift();
			if (!job) throw Error("No job");
			await instance.answer(job);
		}
		try {
			await test(instance, run, send, answers);
		} finally {
			globalThis.fetch = original;
		}
	});
}
it("shares the schedule use cases and validates this turn's targets before mutation", async () => {
	await withAgent(async (_instance, run, send, answers) => {
		run.mockResolvedValueOnce(response("create_reminder", entry));
		await send("毎週風船を準備するよう通知して");
		const repo = createReminderRepository(db);
		const row = (await repo.list(group))[0];
		if (!row) throw Error("No reminder");
		expect(answers[0]).toContain("登録しました");
		const target = { id: row.id, version: row.version, op: "pause" };
		run.mockResolvedValueOnce(response("change_reminder", target));
		await send("通知を止めて");
		expect((await repo.list(group))[0]?.status).toBe("active");
		run
			.mockResolvedValueOnce(response("list_reminders"))
			.mockResolvedValueOnce(response("change_reminder", target));
		await send("風船の通知を止めて");
		expect((await repo.list(group))[0]?.status).toBe("paused");
		run.mockResolvedValueOnce(response("create_task", { ...entry, names: ["自分"] }));
		await send("自分の担当として風船の準備を毎週タスクにして");
		const state = await createFamilyTasks(db).load(group);
		expect(state.tasks[0]?.members[0]?.speaker).toBe(speaker);
		expect(JSON.stringify(run.mock.calls[0]?.[0].query.tools)).not.toMatch(
			/owner_id|groupId|create_account|change_task/,
		);
	});
});
it("requires an inventory and keeps whole-list deletion behind LINE confirmation", async () => {
	await withAgent(async (_instance, run, send, answers) => {
		run
			.mockResolvedValueOnce(response("list_collections"))
			.mockResolvedValueOnce(
				response("manage_collection", { op: "create", name: "架空の店", text: "風船屋" }),
			);
		await send("架空の店リストに風船屋を追加");
		const repo = createFamilyLists(db);
		const list = (await repo.load(group)).lists[0];
		expect(list?.items[0]?.text).toBe("風船屋");
		run
			.mockResolvedValueOnce(response("list_collections"))
			.mockResolvedValueOnce(response("manage_collection", { op: "delete", listId: list?.id }));
		await send("架空の店リストを削除して");
		expect(answers.at(-1)).toContain("削除しますか");
		expect((await repo.load(group)).lists).toHaveLength(1);
	});
});
it("requires verbatim user provenance and suppresses a write after an unsend", async () => {
	await withAgent(async (instance, run, send, answers) => {
		const repo = createLongTermMemory(db);
		run.mockResolvedValueOnce(response("remember", { text: "存在しない記憶" }));
		await send("青い風船が好きと覚えて");
		expect(await repo.list(group, Date.now())).toEqual([]);
		run.mockResolvedValueOnce(response("remember", { text: "青い風船が好き" }));
		await send("青い風船が好きと覚えて");
		const fact = (await repo.list(group, Date.now()))[0];
		expect(fact?.text).toBe("青い風船が好き");
		expect(fact?.sourceIds).toHaveLength(1);
		const before = (await createReminderRepository(db).list(group)).length;
		run.mockImplementationOnce(async () => {
			await instance.receive({
				groupId: group,
				chatType: "group",
				messageId: fact?.sourceIds[0] ?? "",
				eventId: "unsend",
				unsend: true,
				mentioned: false,
				text: "",
				replyToken: "r",
			});
			return response("create_reminder", entry);
		});
		await send("風船を準備する通知を追加して");
		expect(answers).toHaveLength(2);
		expect(await repo.list(group, Date.now())).toEqual([]);
		expect(await createReminderRepository(db).list(group)).toHaveLength(before);
	});
});
it("delegates search and source review without exposing dispatch or taking model-supplied search terms", async () => {
	const search = vi.fn(async () => "検索結果");
	const consult = vi.fn(async () => ({ action: "clarify" as const, question: "どの機能ですか？" }));
	const run = vi.fn();
	const turn = {
		db,
		ai: { gateway: () => ({ run }) } as unknown as Ai,
		gateway: "test",
		group,
		latest: {
			id: "m",
			role: "user" as const,
			speaker,
			text: "質問",
			day: "2026-01-01",
			occurredAt: Date.now(),
		},
		event: "event",
		input: { system: "test", messages: [] },
		deadline: Date.now() + 30000,
		search,
		consult,
		remember: vi.fn(),
	};
	run.mockResolvedValueOnce(response("search_web", { query: "private" }));
	await expect(planToolTurn(turn)).rejects.toThrow();
	expect(search).not.toHaveBeenCalled();
	run.mockResolvedValueOnce(response("search_web"));
	expect((await planToolTurn(turn)).answer).toBe("検索結果");
	run.mockResolvedValueOnce(response("propose_improvement"));
	expect((await planToolTurn(turn)).operation?.action).toBe("clarify");
	expect(consult).toHaveBeenCalledWith(true);
	run.mockResolvedValueOnce(response("approve_improvement"));
	await expect(planToolTurn(turn)).rejects.toThrow();
});
