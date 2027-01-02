import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import reminderMigration from "../../migrations/0003_reminders.sql?raw";
import migration from "../../migrations/0004_improvements.sql?raw";
import memorySchema from "../../migrations/0005_long_term_memories.sql?raw";
import calendarMigration from "../../migrations/0006_calendar_reminders.sql?raw";
import profileMigration from "../../migrations/0007_family_profiles.sql?raw";
import listMigration from "../../migrations/0008_family_lists.sql?raw";
import eventTimeMigration from "../../migrations/0011_reminder_event_time.sql?raw";
import preferences from "../../migrations/0015_family_briefings.sql?raw";
import notificationMigration from "../../migrations/0018_improvement_notifications.sql?raw";
import { improvementSummary } from "../../src/application/improvements/investigation";
import type { GenerationJob } from "../../src/application/ports/generation-queue";
import { scheduleImprovement } from "../../src/bootstrap/automatic-improvement";
import { notifyImprovementPulls } from "../../src/bootstrap/notify-improvement-pulls";
import { briefingSettings } from "../../src/infrastructure/persistence/d1/briefings";
import {
	automaticRequests,
	createImprovementRepository,
} from "../../src/infrastructure/persistence/d1/improvement-repository";
import { decision, modelText } from "./gemini-fixtures";

const db = (env as unknown as { DB: D1Database }).DB;
const repository = createImprovementRepository(db);
beforeAll(async () => {
	await db.exec(preferences.replace(/\n/g, " "));
	await db.exec(memorySchema.replace(/\n/g, " "));
	await (env as unknown as { DB: D1Database }).DB.exec(profileMigration.replace(/\n/g, " "));
	await (env as unknown as { DB: D1Database }).DB.exec(listMigration.replace(/\n/g, " "));
	await db.exec(reminderMigration.replace(/\n/g, " "));
	await db.exec(calendarMigration.replace(/\n/g, " "));
	await db.exec(eventTimeMigration.replace(/\n/g, " "));
	await db.exec(migration.replace(/\n/g, " "));
	await db.exec(notificationMigration.replace(/\n/g, " "));
});
beforeEach(async () => {
	await db.exec("DELETE FROM improvements;");
});

it("deduplicates inbound proposals and atomically claims an approval", async () => {
	const first = await repository.create("group", "event", "Fictional improvement");
	const second = await repository.create("group", "event", "Ignored duplicate");
	expect(first.id).toBe(second.id);
	const claims = await Promise.all([
		repository.claim("group", first.id, 1),
		repository.claim("group", first.id, 1),
	]);
	expect(claims.filter(Boolean)).toHaveLength(1);
	await repository.finish("group", first.id, "uncertain");
	expect(await repository.claim("group", first.id, 1)).toBe(false);
});

it("rejects expired approvals and isolates groups", async () => {
	const row = await repository.create("group", "event", "Fictional improvement");
	expect(await repository.get("other", row.id)).toBeNull();
	expect(await repository.claim("other", row.id, 1)).toBe(false);
	await db
		.prepare("UPDATE improvements SET created_at = unixepoch() - 86401 WHERE id = ?")
		.bind(row.id)
		.run();
	expect(await repository.claim("group", row.id, 1)).toBe(false);
});

it("approves a displayed proposal by postback once, and cancellation prevents approval", async () => {
	const { runInDurableObject } = await import("cloudflare:test");
	const { QuickReplies } = await import("../../src/infrastructure/memory/quick-replies");
	const ns = (
		env as unknown as {
			CONVERSATIONS: DurableObjectNamespace<
				import("../../src/bootstrap/family-conversation-agent").FamilyConversationAgent
			>;
		}
	).CONVERSATIONS;
	await runInDurableObject(ns.get(ns.idFromName(crypto.randomUUID())), async (instance, state) => {
		const jobs: GenerationJob[] = [];
		let aiCalls = 0;
		const consultations: string[] = [];
		Object.defineProperty(instance, "env", {
			value: {
				DB: db,
				LINE_ALLOWED_GROUP_ID: "group",
				LINE_CHANNEL_ACCESS_TOKEN: "test",
				GH_IMPROVEMENT_TOKEN: "test",
				JOBS_QUEUE: {
					send: async (job: GenerationJob) => {
						jobs.push(job);
					},
				},
				AI_GATEWAY_ID: "test",
				AI: {
					gateway: () => ({
						run: async ({ endpoint, query }: { endpoint: string; query: unknown }) => {
							if (endpoint === "v1beta/decisions") {
								const quoted = Boolean(JSON.parse((query as { input: string }).input).quotedBot);
								return decision("new", false, quoted ? "continuation" : "independent", quoted);
							}
							consultations.push(JSON.stringify(query));
							switch (++aiCalls % 2) {
								case 1:
									return modelText(JSON.stringify(["src/application/prompts/tool-agent.ts"]));
								default:
									return modelText(
										JSON.stringify({
											action: "improve",
											specification: "回答を短くしてください",
											example: "雑談",
											expected: "一文で回答",
											counterexample: "詳細希望",
											preserve: "詳しく回答",
										}),
									);
							}
						},
					}),
				},
			},
			configurable: true,
		});
		const original = globalThis.fetch;
		const messages: Array<{
			text: string;
			type: string;
			contents?: {
				body: { contents: { text: string }[] };
				footer: { contents: Array<{ action: { data: string; label: string } }> };
			};
		}> = [];
		let dispatched = 0;
		globalThis.fetch = async (url, init) => {
			if (String(url).startsWith("https://api.github.com/") && init?.method === "GET") {
				if (String(url).endsWith("git/ref/heads/main"))
					return Response.json({ object: { type: "commit", sha: "a".repeat(40) } });
				if (String(url).includes("git/trees/"))
					return Response.json({
						tree: [
							{
								path: "src/application/prompts/tool-agent.ts",
								mode: "100644",
								type: "blob",
								size: 18,
							},
						],
					});
				return new Response("reference source");
			}
			if (String(url).startsWith("https://api.github.com/")) {
				dispatched++;
				return new Response(null, { status: 204 });
			}
			messages.push(JSON.parse(String(init?.body)).messages[0]);
			return Response.json({});
		};
		try {
			const base = {
				chatType: "group" as const,
				groupId: "group",
				speaker: "first",
				mentioned: true,
				text: "改善: 回答を短くしてください",
				replyToken: "r",
				eventId: "proposal",
				messageId: "proposal-message",
				occurredAt: Date.now(),
			};
			await instance.receive(base);
			expect(messages).toHaveLength(0);
			await instance.answer(jobs.shift() as GenerationJob);
			expect(dispatched).toBe(0);
			expect(aiCalls).toBe(2);
			expect(messages[0]?.type).toBe("flex");
			expect(messages[0]?.contents?.body.contents[0]?.text).toContain("回答を短くしてください");
			const approve = messages[0]?.contents?.footer.contents[0]?.action.data ?? "";
			const cancel = messages[0]?.contents?.footer.contents[1]?.action.data ?? "";
			await instance.receive({
				...base,
				mentioned: false,
				speaker: "second",
				text: "",
				eventId: "click",
				messageId: "postback:click",
				occurredAt: Date.now(),
				postback: approve,
			});
			await instance.receive({
				...base,
				mentioned: false,
				text: "",
				eventId: "again",
				messageId: "postback:again",
				occurredAt: Date.now(),
				postback: approve,
			});
			expect(dispatched).toBe(1);
			expect(new QuickReplies(state.storage.sql).consume(cancel, "first", Date.now())).toBeNull();
			const { SessionConversationStore } = await import(
				"../../src/infrastructure/memory/session-conversation-store"
			);
			const store = new SessionConversationStore(state.storage.sql, instance.sessions);
			const topic = store.threads.anchor("proposal-message");
			if (!topic) throw Error("Missing proposal topic");
			const recorded = await store.threadHistory(topic, Date.now() + 1000);
			expect(recorded.find((m) => m.id === "postback:click")).toMatchObject({
				role: "user",
				speaker: "second",
				text: "承認してPR作成",
			});
			expect(recorded.find((m) => m.id === "answer:click")?.role).toBe("assistant");
			expect(JSON.stringify(recorded)).not.toContain(approve);
			expect(JSON.stringify(recorded)).not.toContain("改善承認 ");
			store.recordOutgoing(
				"bot-quote",
				"架空の通知文を短くしますか？改善案を確認してください。",
				Date.now(),
			);
			await instance.receive({
				...base,
				eventId: "other-proposal",
				messageId: "other-message",
				mentioned: false,
				quotedMessageId: "bot-quote",
				text: "お願いします。確認ボタンが見えません",
				occurredAt: Date.now(),
			});
			await instance.answer(jobs.shift() as GenerationJob);
			const last = messages.at(-1);
			expect(consultations.at(-1)).toContain("架空の通知文");
			expect(last?.contents?.footer.contents.map(({ action }) => action.label)).toEqual([
				"承認してPR作成",
				"キャンセル",
			]);
			expect(last?.contents?.body.contents[0]?.text).toContain("承認してPR作成");
			expect(dispatched).toBe(1);
			const cancelledApprove = last?.contents?.footer.contents[0]?.action.data ?? "";
			await instance.receive({
				...base,
				mentioned: false,
				text: "",
				eventId: "cancel",
				messageId: "postback:cancel",
				occurredAt: Date.now(),
				postback: last?.contents?.footer.contents[1]?.action.data ?? "",
			});
			expect(messages.at(-1)?.text).toContain("キャンセルしました");
			await instance.receive({
				...base,
				mentioned: false,
				text: "",
				eventId: "cancelled-approve",
				postback: cancelledApprove,
			});
			expect(dispatched).toBe(1);
		} finally {
			globalThis.fetch = original;
		}
	});
});

const group = `C${"1".repeat(32)}`;
const bindings = { DB: db, LINE_ALLOWED_GROUP_ID: group, LINE_CHANNEL_ACCESS_TOKEN: "fake-token" };
function publishedPull(id: string) {
	const repo = { full_name: "ikki0006/ai-family-assistant" };
	return {
		number: 101,
		html_url: "https://untrusted.example/",
		title: "untrusted title",
		user: { login: "github-actions[bot]" },
		base: { ref: "main", repo },
		head: { ref: `improvement/${id}-v1`, repo },
	};
}
async function nextCheck(id: string) {
	await db
		.prepare(
			"UPDATE improvements SET pr_check_at=unixepoch() WHERE id=? AND pr_check_at IS NOT NULL",
		)
		.bind(id)
		.run();
}
it("notifies the approving group once for the published PR and records the visible LINE reply", async () => {
	const { runInDurableObject } = await import("cloudflare:test");
	const ns = (
		env as unknown as {
			CONVERSATIONS: DurableObjectNamespace<
				import("../../src/bootstrap/family-conversation-agent").FamilyConversationAgent
			>;
		}
	).CONVERSATIONS;
	const config = { ...bindings, CONVERSATIONS: ns };
	const row = await repository.create(
		group,
		"event",
		"架空の表示順を変更\n\n調査コミット: synthetic",
	);
	const other = await repository.create("other", "event", "別グループ");
	await repository.claim("other", other.id, 1);
	const fetcher = vi.fn<typeof fetch>();
	await notifyImprovementPulls(config, fetcher);
	expect(fetcher).not.toHaveBeenCalled();
	expect(await repository.claim(group, row.id, 1)).toBe(true);
	await repository.finish(group, row.id, "dispatched");
	fetcher
		.mockResolvedValueOnce(Response.json([publishedPull(row.id)]))
		.mockResolvedValueOnce(Response.json({ sentMessages: [{ id: "notice-101" }] }));
	await Promise.all([
		notifyImprovementPulls(config, fetcher),
		notifyImprovementPulls(config, fetcher),
	]);
	await nextCheck(row.id);
	await notifyImprovementPulls(config, fetcher);
	expect(fetcher).toHaveBeenCalledTimes(2);
	const [lookup, push] = fetcher.mock.calls;
	const url = new URL(String(lookup?.[0]));
	expect(url.origin + url.pathname).toBe(
		"https://api.github.com/repos/ikki0006/ai-family-assistant/pulls",
	);
	expect(url.searchParams.get("head")).toBe(`ikki0006:improvement/${row.id}-v1`);
	expect(lookup?.[1]?.method).toBe("GET");
	expect(JSON.stringify(lookup)).not.toMatch(/fake-token|架空|authorization/i);
	expect(push?.[0]).toBe("https://api.line.me/v2/bot/message/push");
	const body = JSON.parse(String(push?.[1]?.body));
	expect(body.to).toBe(group);
	const text = body.messages[0].text;
	expect(text).toContain("架空の表示順を変更");
	expect(text).toContain("https://github.com/ikki0006/ai-family-assistant/pull/101");
	expect(text).not.toMatch(/untrusted|synthetic/);
	await runInDurableObject(ns.get(ns.idFromName(group)), async (_instance, state) => {
		expect(
			state.storage.sql.exec("SELECT text FROM family_outgoing WHERE id='notice-101'").one().text,
		).toBe(text);
	});
});
it("waits for a matching bot PR and retries transport failures with the same LINE key, without dispatch", async () => {
	const row = await repository.create(group, "event", "架空の改善");
	await repository.claim(group, row.id, 1);
	await repository.finish(group, row.id, "uncertain");
	const pr = publishedPull(row.id);
	const fetcher = vi
		.fn<typeof fetch>()
		.mockResolvedValueOnce(Response.json([]))
		.mockResolvedValueOnce(
			Response.json([
				publishedPull("different"),
				{ ...pr, user: { login: "someone" } },
				{ ...pr, head: { ...pr.head, repo: { full_name: "fork/ai-family-assistant" } } },
				{ ...pr, base: { ...pr.base, ref: "other" } },
				{ ...pr, number: -1 },
			]),
		)
		.mockResolvedValueOnce(new Response(null, { status: 429 }))
		.mockResolvedValueOnce(Response.json([pr]))
		.mockRejectedValueOnce(new Error("timeout"))
		.mockResolvedValueOnce(Response.json([pr]))
		.mockResolvedValueOnce(
			new Response(null, { status: 409, headers: { "x-line-accepted-request-id": "accepted" } }),
		);
	for (let i = 0; i < 6; i++) {
		await nextCheck(row.id);
		await notifyImprovementPulls(bindings, fetcher);
	}
	expect(fetcher).toHaveBeenCalledTimes(7);
	const posts = fetcher.mock.calls.filter(([, init]) => init?.method === "POST");
	expect(posts.map(([url]) => url)).toEqual(
		Array(2).fill("https://api.line.me/v2/bot/message/push"),
	);
	const keys = posts.map(([, init]) => new Headers(init?.headers).get("x-line-retry-key"));
	expect(keys[0]).toBeTruthy();
	expect(keys[1]).toBe(keys[0]);
	expect((await repository.get(group, row.id))?.status).toBe("uncertain");
});
it("stops looking up failed runs after the notification window", async () => {
	const row = await repository.create(group, "event", "架空の改善");
	await repository.claim(group, row.id, 1);
	await db
		.prepare("UPDATE improvements SET approved_at=unixepoch()-86401 WHERE id=?")
		.bind(row.id)
		.run();
	const fetcher = vi.fn<typeof fetch>();
	await notifyImprovementPulls(bindings, fetcher);
	expect(fetcher).not.toHaveBeenCalled();
});

it("reports a confirmed matching workflow failure once without redispatch or exposing inputs", async () => {
	const row = await repository.create(group, "failure-event", "架空の改善");
	await repository.claim(group, row.id, 1);
	await repository.finish(group, row.id, "dispatched");
	await db
		.prepare("UPDATE improvements SET approved_at=unixepoch()-300 WHERE id=?")
		.bind(row.id)
		.run();
	const run = {
		id: 102,
		display_title: `改善実装（依頼 ${row.id} / 版 1）`,
		status: "completed",
		conclusion: "failure",
	};
	const fetcher = vi
		.fn<typeof fetch>()
		.mockResolvedValueOnce(Response.json([]))
		.mockResolvedValueOnce(Response.json({ workflow_runs: [{ ...run, display_title: "別件" }] }))
		.mockResolvedValueOnce(Response.json([]))
		.mockResolvedValueOnce(Response.json({ workflow_runs: [run] }))
		.mockResolvedValueOnce(Response.json({ sentMessages: [{ id: "failure" }] }));
	await notifyImprovementPulls(bindings, fetcher);
	expect(fetcher).toHaveBeenCalledTimes(2);
	await nextCheck(row.id);
	await notifyImprovementPulls(bindings, fetcher);
	await nextCheck(row.id);
	await notifyImprovementPulls(bindings, fetcher);
	expect(fetcher).toHaveBeenCalledTimes(5);
	expect(JSON.stringify(fetcher.mock.calls.slice(0, 4))).not.toMatch(
		/架空|authorization|dispatches/i,
	);
	expect(fetcher.mock.calls[4]?.[0]).toBe("https://api.line.me/v2/bot/message/push");
	expect(String(fetcher.mock.calls[4]?.[1]?.body)).toContain("actions/runs/102");
});

it("honors the family switch and only schedules fixed cases, at most once across concurrent ticks and releases", async () => {
	const group = `C${"c".repeat(32)}`;
	const bindings = {
		DB: db,
		LINE_ALLOWED_GROUP_ID: group,
		GH_IMPROVEMENT_TOKEN: "fixture",
		CF_VERSION_METADATA: { id: crypto.randomUUID() },
	};
	const settings = briefingSettings(db, group);
	const pending = await repository.create(group, "pending", "private fixture");
	const fetcher = vi.fn(
		async (_url: RequestInfo | URL, _options?: RequestInit) => new Response(null, { status: 204 }),
	);
	const reviews = {
		repeatedIssues: () => [
			"private fixture",
			"improvement:area:private",
			"improvement:analysis",
			"improvement:context",
		],
	};
	const tick = () => scheduleImprovement(bindings, reviews, 0, fetcher);
	expect((await settings.load()).autoImprove).toBe(true);
	await settings.save({ ...(await settings.load()), autoImprove: false });
	await tick();
	expect(fetcher).not.toHaveBeenCalled();
	await settings.save({ ...(await settings.load()), autoImprove: true });
	await Promise.all([tick(), tick()]);
	expect(fetcher).toHaveBeenCalledTimes(1);
	const { inputs } = JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body));
	expect(inputs.specification).toContain("支出の追加質問");
	expect(inputs.specification).toContain("複数月が競合");
	expect(JSON.stringify(inputs)).not.toContain("private");
	expect(JSON.stringify(inputs)).not.toContain(bindings.CF_VERSION_METADATA.id);
	expect((await repository.get(group, pending.id))?.status).toBe("pending");
	expect((await repository.get(group, inputs.request_id))?.status).toBe("dispatched");
	await db.prepare("UPDATE family_briefings SET settings='{}' WHERE group_id=?").bind(group).run();
	const release = bindings.CF_VERSION_METADATA.id;
	expect(await automaticRequests(db, group, release)).toEqual(
		new Map([["improvement:analysis", "dispatched"]]),
	);
	expect(await automaticRequests(db, "other", release)).toEqual(new Map());
	bindings.CF_VERSION_METADATA.id = crypto.randomUUID();
	expect(await automaticRequests(db, group, bindings.CF_VERSION_METADATA.id)).toEqual(new Map());
	await tick();
	expect(fetcher).toHaveBeenCalledTimes(1);
	await db
		.prepare("UPDATE improvements SET created_at=unixepoch()-90000 WHERE id=?")
		.bind(inputs.request_id)
		.run();
	fetcher.mockRejectedValueOnce(new Error("timeout"));
	await tick();
	await tick();
	expect(fetcher).toHaveBeenCalledTimes(2);
	const next = JSON.parse(String(fetcher.mock.calls[1]?.[1]?.body)).inputs;
	expect(next.specification).toContain("見落とした");
	expect((await repository.get(group, next.request_id))?.status).toBe("uncertain");
	const summary = improvementSummary(
		["private", "improvement:context"],
		await automaticRequests(db, group, bindings.CF_VERSION_METADATA.id),
	);
	expect(summary.progress).toMatchObject([{ repeated: true, request: "受付未確認" }]);
	expect(JSON.stringify(summary)).not.toContain("private");
});
