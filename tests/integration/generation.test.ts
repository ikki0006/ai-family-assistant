import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import migration from "../../migrations/0001_generation_claims.sql?raw";
import listMigration from "../../migrations/0008_family_lists.sql?raw";
import { processGenerationBatch } from "../../src/bootstrap/process-generation-batch";
import { createGenerationClaims } from "../../src/infrastructure/persistence/d1/generation-claims";
import { withDecisions } from "./gemini-fixtures";
import { prepareConversationDb, withConversation } from "./queued-agent";

const db = (env as unknown as { DB: D1Database }).DB;
const group = `C${"2".repeat(32)}`;
const run = vi.fn().mockImplementation(async () =>
	Response.json({
		candidates: [{ finishReason: "STOP", content: { parts: [{ text: "こんにちは！" }] } }],
	}),
);
const bindings = {
	DB: db,
	LINE_ALLOWED_GROUP_ID: group,
	LINE_CHANNEL_ACCESS_TOKEN: "test-token",
	AI_GATEWAY_ID: "test-gateway",
	AI: withDecisions(run) as unknown as Ai,
};

beforeAll(async () => {
	await prepareConversationDb(db);
	await (env as unknown as { DB: D1Database }).DB.exec(listMigration.replace(/\n/g, " "));
	await db.exec(migration.replace(/--[^\n]*/g, "").replace(/\n/g, " "));
});
beforeEach(async () => {
	await db.prepare("DELETE FROM generation_claims").run();
	vi.mocked(run).mockClear();
});

function batch(groupId = group, receivedAt = Date.now()) {
	const message = {
		body: {
			eventId: "test-event",
			groupId,
			receivedAt,
			text: "",
			memory: { messageId: "msg", epoch: 0 },
			replyToken: "test-reply",
		},
		id: "queue-id",
		timestamp: new Date(),
		attempts: 1,
		ack: vi.fn(),
		retry: vi.fn(),
	};
	return {
		queue: "test-jobs",
		metadata: { metrics: { backlogCount: 1, backlogBytes: 0 } },
		messages: [message],
		ackAll: vi.fn(),
		retryAll: vi.fn(),
	};
}
function transport() {
	return vi
		.fn<typeof fetch>()
		.mockImplementation(async () => Response.json({ sentMessages: [{ id: "sent" }] }));
}
async function exercise(
	fetcher: typeof fetch,
	test: (active: import("../../src/bootstrap/create-app").Bindings) => Promise<void>,
) {
	const send = vi.fn();
	await withConversation(
		{ ...bindings, JOBS_QUEUE: { send } as unknown as Queue },
		fetcher,
		async (active) => {
			if (!active.CONVERSATIONS) throw Error("Missing binding");
			await active.CONVERSATIONS.get(active.CONVERSATIONS.idFromName(group)).receive({
				eventId: "test-event",
				messageId: "msg",
				occurredAt: Date.now(),
				groupId: group,
				chatType: "group",
				speaker: "user",
				text: "こんにちは",
				mentioned: true,
				replyToken: "test-reply",
			});
			expect(send).toHaveBeenCalledExactlyOnceWith({
				...batch().messages[0]?.body,
				receivedAt: expect.any(Number),
			});
			await test(active);
		},
	);
}

it("generates with Gemini through AI Gateway and D1 deduplication, then replies once", async () => {
	const fetcher = transport();
	const first = batch();
	await exercise(fetcher, async (active) => {
		await processGenerationBatch(first, active);
		await processGenerationBatch(batch(), active);
	});
	expect(first.messages[0]?.ack).toHaveBeenCalledOnce();
	expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body)).messages[0].text).toBe(
		"こんにちは！",
	);
	expect(run).toHaveBeenCalledOnce();
	expect(run.mock.calls[0]?.[0].endpoint).toBe("v1beta/models/gemini-helium:generateContent");
	expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([
		"https://api.line.me/v2/bot/message/reply",
	]);
	const rows = await db.prepare("SELECT * FROM generation_claims").all();
	expect(rows.results).toEqual([{ event_id: "test-event", created_at: expect.any(Number) }]);
});

it("allows only one concurrent generation claim", async () => {
	const claims = createGenerationClaims(db);
	const results = await Promise.all([
		claims.claim("same-event", Date.now()),
		claims.claim("same-event", Date.now()),
	]);
	expect(results.filter(Boolean)).toHaveLength(1);
});

it("rechecks authorization and drops stale jobs before model calls", async () => {
	const answerQueuedText = vi.fn();
	for (const value of [batch(`C${"3".repeat(32)}`), batch(group, Date.now() - 11 * 60_000)]) {
		await processGenerationBatch(value, {
			...bindings,
			CONVERSATIONS: { idFromName: vi.fn(), get: vi.fn().mockReturnValue({ answerQueuedText }) },
		});
		expect(value.messages[0]?.ack).toHaveBeenCalledOnce();
	}
	expect(answerQueuedText).not.toHaveBeenCalled();
});

it("uses Push for delayed jobs", async () => {
	const fetcher = transport();
	await exercise(fetcher, async (active) => {
		await processGenerationBatch(batch(group, Date.now() - 60_000), active);
	});
	expect(fetcher.mock.calls[0]?.[0]).toBe("https://api.line.me/v2/bot/message/push");
});

it("sends a failed delivery toward the DLQ and never regenerates that event", async () => {
	const fetcher = transport();
	fetcher.mockResolvedValueOnce(new Response("failure", { status: 500 }));
	await exercise(fetcher, async (active) => {
		const first = batch();
		await processGenerationBatch(first, active);
		expect(first.messages[0]?.retry).toHaveBeenCalledOnce();
		await processGenerationBatch(batch(), active);
	});
	expect(fetcher).toHaveBeenCalledOnce();
});

it("acks ignored jobs, retries malformed or unavailable jobs, and continues the batch", async () => {
	const original = batch();
	const template = original.messages[0];
	if (!template) throw new Error("Missing fixture");
	const bodies: unknown[] = [
		{ type: "memory", groupId: group, token: 123 },
		{ type: "tasks", groupId: "other-family" },
		{ type: "tasks", groupId: group },
		{ type: "reminder", groupId: group },
		template.body,
	];
	const messages = bodies.map((body, index) => ({
		...template,
		id: `mixed-${index}`,
		body,
		ack: vi.fn(),
		retry: vi.fn(),
	}));
	await exercise(transport(), async (active) => {
		if (!active.CONVERSATIONS) throw Error("Missing binding");
		const agent = active.CONVERSATIONS.get(active.CONVERSATIONS.idFromName(group));
		vi.spyOn(agent, "deliverTasks").mockRejectedValueOnce(new Error("Unavailable"));
		await processGenerationBatch({ ...original, messages }, active);
	});
	for (const index of [0, 1, 4]) {
		expect(messages[index]?.ack).toHaveBeenCalledOnce();
		expect(messages[index]?.retry).not.toHaveBeenCalled();
	}
	for (const index of [2, 3]) {
		expect(messages[index]?.retry).toHaveBeenCalledOnce();
		expect(messages[index]?.ack).not.toHaveBeenCalled();
	}
	expect(run).toHaveBeenCalledOnce();
});

it("drops queued conversation scans without the family conversation binding", async () => {
	const queued = batch();
	const message = queued.messages[0];
	if (!message) throw new Error("Missing fixture");
	Object.assign(message.body, { passive: true, threadScan: true });
	await processGenerationBatch(queued, bindings);
	expect(message.ack).toHaveBeenCalledOnce();
	expect(run).not.toHaveBeenCalled();
	expect((await db.prepare("SELECT * FROM generation_claims").all()).results).toEqual([]);
});

it("never claims a text job without the conversation binding or a valid memory reference", async () => {
	const get = vi.fn();
	for (const missingStore of [true, false]) {
		const queued = batch();
		const msg = queued.messages[0];
		if (!msg) throw Error("Missing fixture");
		if (!missingStore) Object.assign(msg.body, { memory: undefined, text: "untracked" });
		await processGenerationBatch(
			queued,
			missingStore ? bindings : { ...bindings, CONVERSATIONS: { idFromName: vi.fn(), get } },
		);
		expect(msg.retry).toHaveBeenCalledOnce();
		expect(msg.ack).not.toHaveBeenCalled();
	}
	expect(get).not.toHaveBeenCalled();
	expect(run).not.toHaveBeenCalled();
	expect((await db.prepare("SELECT * FROM generation_claims").all()).results).toEqual([]);
});

it("truncates replies at 2,000 characters without splitting surrogate pairs", async () => {
	const fetcher = transport();
	run.mockImplementationOnce(async () =>
		Response.json({
			candidates: [{ finishReason: "STOP", content: { parts: [{ text: "🐟".repeat(3000) }] } }],
		}),
	);
	await exercise(fetcher, async (active) => processGenerationBatch(batch(), active));
	const delivered = JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body)).messages[0];
	expect(delivered.text).toBe("🐟".repeat(2000));
});
it("reports a generation error without echoing private details or retrying delivery", async () => {
	const fetcher = transport();
	run.mockRejectedValueOnce(new Error("private key"));
	await exercise(fetcher, async (active) => processGenerationBatch(batch(), active));
	expect(fetcher).toHaveBeenCalledOnce();
	const body = String(fetcher.mock.calls[0]?.[1]?.body);
	expect(body).not.toContain("private key");
	expect(body).toContain("確認コード");
});
