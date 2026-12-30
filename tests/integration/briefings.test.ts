import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, expect, it, vi } from "vitest";
import migration from "../../migrations/0015_family_briefings.sql?raw";
import moneytreeMigration from "../../migrations/0019_moneytree.sql?raw";
import moneytreeIdMigration from "../../migrations/0020_moneytree_account_id.sql?raw";
import balanceVersion from "../../migrations/0021_balance_account_version.sql?raw";
import { deliverBriefings } from "../../src/application/proactive/deliver";
import type { FamilyConversationAgent } from "../../src/bootstrap/family-conversation-agent";
import { defaults } from "../../src/domain/proactive/schedule";
import { FamilyDeliveries } from "../../src/infrastructure/memory/delivery-log";
import { briefingSettings } from "../../src/infrastructure/persistence/d1/briefings";
const { DB: db, CONVERSATIONS: ns } = env as unknown as {
	DB: D1Database;
	CONVERSATIONS: DurableObjectNamespace<FamilyConversationAgent>;
};
import balanceSchema from "../../migrations/0010_private_balances.sql?raw";
import assetSchema from "../../migrations/0016_assets.sql?raw";
import assetSettings from "../../migrations/0017_family_asset_settings.sql?raw";
beforeAll(async () => {
	await db.exec(assetSettings.replaceAll("\n", " "));
	for (const sql of [
		balanceSchema,
		assetSchema,
		moneytreeMigration,
		moneytreeIdMigration,
		balanceVersion,
	])
		await db.exec(sql.replace(/--[^\n]*/g, "").replaceAll("\n", " "));
	await db.exec(migration.replaceAll("\n", " "));
});
it("bounds settings writes to one group and rejects stale edits", async () => {
	const repo = briefingSettings(db, "family");
	expect(await repo.save({ ...defaults, limit: 1 })).toBe(true);
	expect(await repo.save(defaults)).toBe(false);
	expect(await repo.save({ ...defaults, version: 1, limit: 3 })).toBe(true);
	expect(await repo.save({ ...defaults, version: 1 })).toBe(false);
	expect(await repo.load()).toMatchObject({ limit: 3, version: 2 });
	expect(await briefingSettings(db, "other").load()).toEqual(defaults);
});
it("reserves once across retries after unknown LINE delivery, even across restarts", async () => {
	await runInDurableObject(ns.get(ns.idFromName(crypto.randomUUID())), async (_, state) => {
		const now = Date.parse("2030-01-01T08:00:00+09:00");
		const send = vi.fn().mockRejectedValueOnce(Error("timeout"));
		const run = () =>
			deliverBriefings(
				now,
				briefingSettings(db, "retry"),
				new FamilyDeliveries(state.storage.sql),
				(fn) => fn(),
				async () => ({ current: async () => true, send }),
				() => now,
			);
		await expect(run()).rejects.toThrow("timeout");
		await run();
		expect(send).toHaveBeenCalledOnce();
	});
});
import { createWeb } from "../../src/bootstrap/web";
import { webRouter } from "../../src/presentation/router/web";
it("requires an authenticated same-origin family write and a valid five-minute slot", async () => {
	const web = createWeb({
		DB: db,
		ASSETS: { fetch },
		LINE_ALLOWED_GROUP_ID: `C${"a".repeat(32)}`,
		WEB_ACCESS_TEAM: "team",
		WEB_ACCESS_EMAILS: "a@b.invalid",
		WEB_ACCESS_AUD: "web",
	});
	if (!web) throw Error();
	const app = webRouter({ ...web, verify: async () => ({ owner: "member" }) });
	const url = "https://example.invalid/api/briefings";
	const headers = {
		"Cf-Access-Jwt-Assertion": "test",
		"Content-Type": "application/json",
		"X-Family-Request": "1",
		Origin: "https://example.invalid",
	};
	const post = (morningAt: string, origin = headers.Origin) =>
		app.request(url, {
			method: "POST",
			headers: { ...headers, Origin: origin },
			body: JSON.stringify({ ...defaults, morningAt }),
		});
	expect((await app.request(url)).status).toBe(401);
	expect((await post("08:00", "https://other.invalid")).status).toBe(403);
	expect((await post("23:59")).status).toBe(400);
	expect((await post("08:05")).status).toBe(200);
	expect((await post("08:15")).status).toBe(409);
	expect(await (await app.request(url, { headers })).json()).toMatchObject({
		settings: { morningAt: "08:05", version: 1 },
	});
});
import { assetPanel } from "../../src/bootstrap/assets";
import { SessionConversationStore } from "../../src/infrastructure/memory/session-conversation-store";
async function enableReport(group: string, now: number) {
	const panel = assetPanel(db, group);
	const id = crypto.randomUUID();
	const label = { category: "預貯金", plan: "通常", liquid: "すぐ使える" } as const;
	expect(
		await panel.change("test", {
			type: "create",
			id,
			name: "例示口座",
			profile: { ...label, bank: "", holder: "", included: true },
		}),
	).toBe("ok");
	expect(
		await panel.change("test", {
			type: "record",
			id,
			head: 0,
			version: 1,
			key: crypto.randomUUID(),
			at: new Date(now).toISOString(),
			yen: 456789,
			details: { parts: [{ ...label, yen: 456789 }], fx: null },
		}),
	).toBe("ok");
	expect(
		await panel.change("test", {
			type: "settings",
			report: true,
			version: 0,
			goal: { month: "2031-12", yen: 500000 },
		}),
	).toBe("ok");
}
import { modelText } from "./gemini-fixtures";
it("links a permitted proposal once and suppresses repeats across queue redelivery", async () => {
	await runInDurableObject(ns.get(ns.idFromName(crypto.randomUUID())), async (instance, state) => {
		const group = `C${"d".repeat(32)}`;
		const tick = Date.parse("2030-03-01T10:00:00+09:00");
		const settings = briefingSettings(db, group);
		await settings.save({ ...defaults, level: "active", limit: 3 });
		const clock = vi.spyOn(Date, "now").mockReturnValue(tick);
		const original = globalThis.fetch;
		const run = vi.fn(async () => modelText('{"index":0,"hint":"discuss"}'));
		const queue = vi.fn();
		Object.defineProperty(instance, "env", {
			configurable: true,
			value: {
				DB: db,
				LINE_ALLOWED_GROUP_ID: group,
				AI: { gateway: () => ({ run }) },
				AI_GATEWAY_ID: "test",
				LINE_CHANNEL_ACCESS_TOKEN: "test",
				JOBS_QUEUE: { send: queue },
			},
		});
		const store = new SessionConversationStore(state.storage.sql, instance.sessions);
		let count = 0;
		const sent = vi.fn<typeof fetch>(async () =>
			Response.json({ sentMessages: [{ id: count++ === 0 ? "line" : crypto.randomUUID() }] }),
		);
		globalThis.fetch = sent;
		try {
			await store.append(
				{
					id: "source",
					day: "2030-03-01",
					occurredAt: tick - 7200000,
					role: "user",
					text: "予約しよう",
					speaker: "a",
				},
				"id",
				tick,
			);
			store.threads.link("source", "topic");
			const batch = await store.memoryBatch(store.claimMemory(tick, true) ?? "", tick);
			if (!batch) throw Error();
			await store.completeMemory(batch, "予約", {
				title: "旅行",
				status: "active",
				nextAction: { action: "宿を予約する", owner: null, source: "source", revisitAt: null },
			});
			await instance.scheduleBriefings(tick);
			expect(queue).toHaveBeenCalledWith({ type: "briefing", groupId: group, tick });
			await instance.runBriefings(tick);
			await instance.runBriefings(tick);
			expect(store.threads.anchor("line")).toBe("topic");
			expect(store.threads.needsApproval("topic")).toBe(true);
			clock.mockReturnValue(tick + 3600000);
			await instance.runBriefings(tick + 3600000);
			expect(run).toHaveBeenCalledOnce();
			expect(sent).toHaveBeenCalledOnce();
			expect(store.outgoing("line", tick)).toContain("宿を予約する");
			let items = JSON.parse(String(sent.mock.calls[0]?.[1]?.body)).messages[0].quickReply.items;
			const click = async (index: number) => {
				const eventId = crypto.randomUUID();
				await instance.receive({
					groupId: group,
					chatType: "group",
					speaker: "a",
					eventId,
					messageId: `postback:${eventId}`,
					mentioned: true,
					postback: items[index].action.data,
					occurredAt: Date.now(),
					replyToken: "r",
					text: "",
				});
			};
			await settings.save({ ...defaults, version: 1, limit: 3 });
			await click(1);
			await click(0);
			expect(await instance.briefingStats()).toMatchObject({
				proposals: 1,
				helpful: 0,
				later: 1,
				extra: 1,
				skipped: 1,
				suppressed: 1,
				filtered: 0,
			});
			expect(run).toHaveBeenCalledOnce();
			await enableReport(group, tick);
			run.mockResolvedValueOnce(modelText('{"index":0,"hint":"budget"}'));
			clock.mockReturnValue(tick + 7200000);
			await instance.runBriefings(tick + 7200000);
			expect(run).toHaveBeenCalledTimes(2);
			const budgetBody = String(sent.mock.calls.at(-1)?.[1]?.body);
			expect(budgetBody).toContain("456,789円");
			expect(JSON.stringify(run.mock.calls)).not.toMatch(/456,789|456789|例示口座/);
			expect(
				JSON.stringify(state.storage.sql.exec("SELECT * FROM family_outgoing").toArray()),
			).not.toContain("456,789");
			items = JSON.parse(String(sent.mock.calls.at(-1)?.[1]?.body)).messages[0].quickReply.items;
			await click(2);
			await settings.save({ ...defaults, version: 2, level: "active", limit: 3 });
			clock.mockReturnValue(tick + 10800000);
			await instance.runBriefings(tick + 10800000);
			expect(run).toHaveBeenCalledTimes(2);
			expect(await instance.briefingStats()).toMatchObject({ proposals: 2, dismiss: 1, extra: 2 });
			expect((await instance.webJobs({ page: 1 })).jobs).toEqual([]);
			expect(
				JSON.stringify(state.storage.sql.exec("SELECT * FROM family_deliveries").toArray()),
			).not.toMatch(/宿|予約|source/);
		} finally {
			globalThis.fetch = original;
			clock.mockRestore();
		}
	});
});
it("snoozes a single candidate, respects limits and expires aggregate history", async () => {
	await runInDurableObject(ns.get(ns.idFromName(crypto.randomUUID())), async (_, state) => {
		const log = new FamilyDeliveries(state.storage.sql);
		const now = Date.parse("2030-03-01T10:00:00+09:00");
		const slot = { kind: "extra" as const, key: "a", day: "2030-03-01" };
		expect(log.reserve(slot, now, "proposal")).toBe(true);
		log.sent(slot);
		expect(log.react("a", "later", now)).toBe(true);
		expect(log.react("a", "helpful", now)).toBe(false);
		expect(log.eligible("proposal", now + 3599999)).toBe(false);
		expect(log.eligible("proposal", now + 3600000)).toBe(true);
		const second = { ...slot, key: "b" };
		expect(log.available(second, defaults, now + 3600000)).toBe(true);
		expect(log.reserve(second, now + 3600000, "proposal")).toBe(true);
		log.sent(second);
		expect(log.react("b", "dismiss", now + 3600001)).toBe(true);
		expect(log.eligible("proposal", now + 7200000)).toBe(false);
		expect(log.available({ ...slot, key: "c" }, defaults, now + 7200000)).toBe(false);
		expect(log.stats(now + 7200000)).toMatchObject({ extra: 2, later: 1, dismiss: 1, helpful: 0 });
		log.prune(now + 31 * 86400000);
		expect(state.storage.sql.exec("SELECT * FROM family_deliveries").toArray()).toHaveLength(0);
	});
});
import reminders from "../../migrations/0003_reminders.sql?raw";
import recurrence from "../../migrations/0006_calendar_reminders.sql?raw";
import profiles from "../../migrations/0007_family_profiles.sql?raw";
import tasks from "../../migrations/0009_family_tasks.sql?raw";
import eventTime from "../../migrations/0011_reminder_event_time.sql?raw";
import { createFamilyTasks } from "../../src/infrastructure/persistence/d1/family-tasks";
import { createReminderRepository } from "../../src/infrastructure/persistence/d1/reminders";
it("delivers a single 08:00 agenda with group-local reminders during a calendar outage", async () => {
	for (const sql of [reminders, recurrence, profiles, tasks, eventTime])
		await db.exec(sql.replace(/--[^\n]*/g, "").replaceAll("\n", " "));
	const tick = Date.parse("2030-03-01T08:00:00+09:00");
	const group = `C${"c".repeat(32)}`;
	const repo = createReminderRepository(db);
	await createFamilyTasks(db).save(group, "new", { tasks: [], version: 0 }, [
		{
			id: "task",
			title: "架空の作業",
			schedule: { kind: "once", at: tick + 7200000 },
			nextAt: tick + 7200000,
			members: [{ name: "A", speaker: "a" }],
			occurrences: [],
			notifiedDay: null,
			status: "active",
		},
	]);
	await repo.create(group, "current", "架空の荷物", { kind: "once", at: tick + 3600000 });
	await repo.create("other", "another", "別の家族", { kind: "once", at: tick + 3600000 });
	await runInDurableObject(ns.get(ns.idFromName(crypto.randomUUID())), async (instance, state) => {
		const clock = vi.spyOn(Date, "now").mockReturnValue(tick);
		const original = globalThis.fetch;
		const sent = vi.fn<typeof fetch>(async () =>
			Response.json({ sentMessages: [{ id: "morning" }] }),
		);
		Object.defineProperty(instance, "env", {
			configurable: true,
			value: {
				DB: db,
				LINE_ALLOWED_GROUP_ID: group,
				LINE_CHANNEL_ACCESS_TOKEN: "fixture",
				AI: { gateway: () => ({ run: vi.fn() }) },
				AI_GATEWAY_ID: "test",
				GOOGLE_CALENDAR_CLIENT_ID: "fixture",
				GOOGLE_CALENDAR_CLIENT_SECRET: "fixture",
				CALENDAR_TOKEN_KEY: "fixture",
			},
		});
		globalThis.fetch = sent;
		try {
			await instance.runBriefings(tick);
			clock.mockReturnValue(tick + 300000);
			await instance.runBriefings(tick + 300000);
			expect(sent).toHaveBeenCalledOnce();
			const message = JSON.parse(String(sent.mock.calls[0]?.[1]?.body));
			expect(message.to).toBe(group);
			expect(message.messages[0].text).toContain("09:00　通知　架空の荷物");
			expect(message.messages[0].text).toContain("10:00　タスク　架空の作業");
			expect(message.messages[0].text).toContain("取得できません");
			expect(message.messages[0].text).not.toContain("別の家族");
			const store = new SessionConversationStore(state.storage.sql, instance.sessions);
			expect(store.outgoing("morning", tick)).not.toContain("架空の荷物");
			expect(await instance.briefingStats()).toMatchObject({
				scheduled: 1,
				proposals: 0,
				calendarMissing: 1,
				empty: 0,
			});
			expect(message.messages[0].text).not.toContain("純資産");
			await enableReport(group, tick);
			const mid = tick + 14 * 86400000;
			clock.mockReturnValue(mid);
			// The prior chat send is uncertain. Keep the scheduled report but omit suggestions.
			const log = new FamilyDeliveries(state.storage.sql);
			const chat = { kind: "extra", day: "2030-03-15", key: "chat/prior" } as const;
			expect(log.reserve(chat, mid - 60000)).toBe(true);
			await instance.runBriefings(mid);
			await instance.runBriefings(mid);
			expect(sent).toHaveBeenCalledTimes(2);
			expect(await instance.briefingStats()).toMatchObject({ scheduled: 2, suppressed: 1 });
			const report = String(sent.mock.calls.at(-1)?.[1]?.body);
			expect(report).toContain("456,789円");
			expect(report).toContain("あと43,211円");
			expect(store.outgoing("morning", mid)).not.toContain("456,789");
		} finally {
			clock.mockRestore();
			globalThis.fetch = original;
		}
	});
});

it("uses reserved deliveries for the 30-minute gap without suppressing scheduled agendas", async () => {
	await runInDurableObject(ns.get(ns.idFromName(crypto.randomUUID())), async (_, state) => {
		const log = new FamilyDeliveries(state.storage.sql);
		const day = "2031-04-01";
		const now = Date.parse(`${day}T10:00:00+09:00`);
		const gap = 30 * 60000;
		const chat = { kind: "extra", day, key: "chat/1" } as const;
		const agenda = { kind: "morning", day, key: "agenda" } as const;
		log.skip({ ...chat, key: "skipped" }, now, "declined");
		expect(log.recentSuggestion(now)).toBe(false);
		expect(log.reserve(chat, now)).toBe(true);
		const restarted = new FamilyDeliveries(state.storage.sql);
		expect(restarted.recentSuggestion(now + gap - 1)).toBe(true);
		expect(restarted.available(agenda, defaults, now + 1)).toBe(true);
		expect(restarted.reserve(agenda, now + 1)).toBe(true);
		restarted.sent(agenda);
		// A plain agenda delays extra messages but is not itself a suggestion.
		expect(restarted.recentSuggestion(now + gap)).toBe(false);
		const next = { ...chat, key: "chat/2" };
		expect(restarted.available(next, defaults, now + gap)).toBe(false);
		expect(restarted.available(next, defaults, now + gap + 1)).toBe(true);
		const evening = { kind: "evening", day, key: "evening" } as const;
		expect(restarted.reserve(evening, now + gap + 1, "proposal")).toBe(true);
		expect(restarted.recentSuggestion(now + gap + 2)).toBe(true);
		restarted.sent(evening);
		expect(restarted.recentSuggestion(now + gap * 2)).toBe(true);
		expect(restarted.recentSuggestion(now + gap * 2 + 1)).toBe(false);
	});
});

it("shares a topic cooldown across chat and briefings and honors feedback", async () => {
	await runInDurableObject(ns.get(ns.idFromName(crypto.randomUUID())), async (_, state) => {
		const sql = state.storage.sql;
		const log = new FamilyDeliveries(sql);
		const hour = 3600000;
		const now = Date.now();
		sql.exec("INSERT INTO threads(id,created_at,last_message_at) VALUES('travel',?,?)", now, now);
		const slot = { kind: "extra", day: "2031-04-01", key: "chat/1" } as const;
		expect(log.reserve(slot, now, undefined, undefined, { thread: "travel" })).toBe(true);
		expect(log.topicAllowed("travel", now + hour)).toBe(false);
		expect(log.topicAllowed("other", now + hour)).toBe(true);
		expect(
			log.reserve({ ...slot, key: "morning" }, now + hour, "key", "selected", { thread: "travel" }),
		).toBe(false);
		for (const [index, reaction] of (["later", "dismiss"] as const).entries()) {
			const at = now + (24 + index * 2) * hour;
			const current = { ...slot, key: reaction };
			expect(log.reserve(current, at, "key", "selected", { thread: "travel" })).toBe(true);
			log.sent(current);
			expect(log.react(reaction, reaction, at)).toBe(true);
			expect(log.topicAllowed("travel", at + hour - 1)).toBe(false);
			expect(log.topicAllowed("travel", at + hour * 25)).toBe(reaction === "later");
		}
		log.prune(now + 32 * 24 * hour);
		expect(log.topicAllowed("travel", now + 32 * 24 * hour)).toBe(true);
	});
});
it("remembers dismissals for the same occurrence even if a topic is linked later", async () => {
	await runInDurableObject(ns.get(ns.idFromName(crypto.randomUUID())), async (_, state) => {
		const log = new FamilyDeliveries(state.storage.sql);
		const now = Date.now();
		const slot = { key: "a", kind: "morning", day: "2031-04-01" } as const;
		expect(log.reserve(slot, now, "calendar", "selected", { occurrence: "opaque" })).toBe(true);
		log.sent(slot);
		expect(log.react("a", "dismiss", now)).toBe(true);
		expect(
			log.allowed({ thread: "topic", occurrence: "opaque", changed: true }, now + 86400000),
		).toBe(false);
		expect(log.allowed({ thread: "topic", occurrence: "other" }, now + 86400000)).toBe(true);
	});
});

it("tracks a moved start and a return to the original time, then forgets the association", async () => {
	await runInDurableObject(ns.get(ns.idFromName(crypto.randomUUID())), async (instance, state) => {
		const sql = state.storage.sql;
		const log = new FamilyDeliveries(sql);
		const store = new SessionConversationStore(sql, instance.sessions);
		const t = {
			thread: "trip",
			source: "m",
			action: "発券",
			at: 1,
			version: 1,
			owner: null,
			revisitAt: null,
		};
		sql.exec("INSERT INTO threads(id,created_at,last_message_at) VALUES('trip',1,1)");
		sql.exec("INSERT INTO thread_sources(message_id,thread) VALUES ('m','trip')");
		sql.exec("INSERT INTO thread_actions(thread,source,action) VALUES('trip','m','発券')");
		expect(store.threads.observeAction(t, "occ", "A")).toEqual({ changed: false, sequence: 0 });
		expect(store.threads.observeAction(t, "other", "B")).toBeUndefined();
		expect(store.threads.observeAction(t, "occ", "B")).toEqual({ changed: true, sequence: 1 });
		const slot = { key: "s", kind: "morning", day: "2031-04-01" } as const;
		expect(
			log.reserve(slot, Date.now(), "change", "selected", {
				thread: "trip",
				occurrence: "occ",
				changed: true,
				moment: "B",
			}),
		).toBe(true);
		expect(store.threads.observeAction(t, "occ", "B")).toEqual({ changed: false, sequence: 1 });
		expect(store.threads.observeAction(t, "occ", "A")).toEqual({ changed: true, sequence: 2 });
		sql.exec("DELETE FROM thread_sources WHERE message_id='m'");
		expect(store.threads.observeAction(t, "occ", "A")).toBeUndefined();
	});
});

it("counts preparation matching separately from selection, once per slot until expiry", async () => {
	await runInDurableObject(ns.get(ns.idFromName(crypto.randomUUID())), async (_, state) => {
		const log = new FamilyDeliveries(state.storage.sql);
		const tick = Date.parse("2030-03-01T08:00:00+09:00");
		const send = vi.fn();
		const run = (at: number, linked: boolean) =>
			deliverBriefings(
				at,
				{ load: async () => defaults, save: vi.fn() },
				log,
				(fn) => fn(),
				async () => ({
					current: async () => true,
					decision: "declined",
					linked,
					send,
				}),
				() => at,
			);
		await run(tick, true);
		await run(tick + 3600000, false);
		await run(tick + 3600000, true);
		expect(send).toHaveBeenCalledExactlyOnceWith("2030-03-01/morning", false);
		expect(log.stats(tick + 3600000)).toMatchObject({
			scheduled: 1,
			extra: 0,
			proposals: 0,
			declined: 2,
			matched: 1,
			unmatched: 1,
			stale: 0,
		});
		log.prune(tick + 31 * 86400000);
		expect(state.storage.sql.exec("SELECT * FROM delivery_preparations").toArray()).toEqual([]);
	});
});
