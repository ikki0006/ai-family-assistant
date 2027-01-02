import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, expect, it, vi } from "vitest";
import migration from "../../migrations/0015_family_briefings.sql?raw";
import moneytreeMigration from "../../migrations/0019_moneytree.sql?raw";
import moneytreeIdMigration from "../../migrations/0020_moneytree_account_id.sql?raw";
import balanceVersion from "../../migrations/0021_balance_account_version.sql?raw";
import weeklySettings from "../../migrations/0022_weekly_asset_suggestions.sql?raw";
import funds from "../../migrations/0023_family_asset_funds.sql?raw";
import spending from "../../migrations/0024_family_asset_spending.sql?raw";
import household from "../../migrations/0025_family_asset_household.sql?raw";
import principal from "../../migrations/0027_household_principal.sql?raw";
import proposalMigration from "../../migrations/0028_moneytree_household.sql?raw";
import spendingCards from "../../migrations/0032_spending_cards.sql?raw";
import { deliverBriefings } from "../../src/application/proactive/deliver";
import type { FamilyConversationAgent } from "../../src/bootstrap/family-conversation-agent";
import { defaults } from "../../src/domain/proactive/schedule";
import { FamilyDeliveries } from "../../src/infrastructure/memory/delivery-log";
import { conversationLog } from "../../src/infrastructure/observability/diagnostics";
import { briefingSettings } from "../../src/infrastructure/persistence/d1/briefings";
const { DB: db, CONVERSATIONS: ns } = env as unknown as {
	DB: D1Database;
	CONVERSATIONS: DurableObjectNamespace<FamilyConversationAgent>;
};
import balanceSchema from "../../migrations/0010_private_balances.sql?raw";
import assetSchema from "../../migrations/0016_assets.sql?raw";
import assetSettings from "../../migrations/0017_family_asset_settings.sql?raw";
beforeAll(async () => {
	for (const sql of [
		collectionMigration,
		reminders,
		recurrence,
		profiles,
		tasks,
		eventTime,
		funds,
		spending,
		spendingCards,
		household,
		principal,
	])
		await db.exec(sql.replace(/--[^\n]*/g, "").replaceAll("\n", " "));
	await db.exec(proposalMigration);
	await db.exec(assetSettings.replaceAll("\n", " "));
	await db.exec(weeklySettings);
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
			weekly: false,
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
			).toContain("456,789");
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
import collectionMigration from "../../migrations/0002_garbage_reminders.sql?raw";
import reminders from "../../migrations/0003_reminders.sql?raw";
import recurrence from "../../migrations/0006_calendar_reminders.sql?raw";
import profiles from "../../migrations/0007_family_profiles.sql?raw";
import tasks from "../../migrations/0009_family_tasks.sql?raw";
import eventTime from "../../migrations/0011_reminder_event_time.sql?raw";
import { createFamilyTasks } from "../../src/infrastructure/persistence/d1/family-tasks";
import { createReminderRepository } from "../../src/infrastructure/persistence/d1/reminders";
it("delivers a single 08:00 agenda with group-local reminders during a calendar outage", async () => {
	const tick = Date.parse("2030-03-01T08:00:00+09:00");

	await db
		.prepare("INSERT OR REPLACE INTO garbage_schedule(id,config_json) VALUES(1,?)")
		.bind(
			JSON.stringify({
				validFrom: "2030-01-01",
				validThrough: "2030-12-31",
				rules: [],
				overrides: { "2030-03-01": ["架空品目"] },
			}),
		)
		.run();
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
			expect(message.messages[0].text).toContain("架空品目");
			expect(message.messages[0].text).toContain("09:00　通知　架空の荷物");
			expect(message.messages[0].text).toContain("10:00　タスク　架空の作業");
			expect(message.messages[0].text).toContain("取得できません");
			expect(message.messages[0].text).not.toContain("別の家族");
			const store = new SessionConversationStore(state.storage.sql, instance.sessions);
			expect(store.outgoing("morning", tick)).toBe(message.messages[0].text);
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
			expect(store.outgoing("morning", mid)).toBe(JSON.parse(report).messages[0].text);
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
it("deduplicates a combined umbrella and event independently after a time change", async () => {
	await runInDurableObject(ns.get(ns.idFromName(crypto.randomUUID())), async (_, state) => {
		const log = new FamilyDeliveries(state.storage.sql);
		const now = Date.now();
		const slot = { key: "early", day: "2031-04-01", kind: "morning" } as const;
		const subject = { occurrence: "opaque", moment: "startA" };
		expect(log.reserve(slot, now, "rain", "selected", subject)).toBe(true);
		log.sent(slot);
		expect(log.eligible("rain", now + 3600000)).toBe(false);
		expect(log.allowed(subject, now + 3600000)).toBe(false);
		expect(log.allowed({ ...subject, moment: "startB" }, now + 3600000)).toBe(true);
		expect(log.eligible("other-forecast", now + 3600000)).toBe(true);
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

import { runBriefings } from "../../src/bootstrap/briefings";
import { QuickReplies } from "../../src/infrastructure/memory/quick-replies";
import { createBalanceRepository } from "../../src/infrastructure/persistence/d1/balances";

const monday = Date.parse("2030-03-04T08:00:00+09:00");
const week = 7 * 86400000;
async function withMondays(
	check: (ctx: {
		group: string;
		deliver: (now: number, change?: () => Promise<void>) => Promise<void>;
		messages: string[];
		buttons: string[][];
		sql: SqlStorage;
		store: SessionConversationStore;
		run: ReturnType<typeof vi.fn>;
	}) => Promise<void>,
	investigations = false,
) {
	await runInDurableObject(ns.get(ns.idFromName(crypto.randomUUID())), async (instance, state) => {
		const group = `C${crypto.randomUUID().replaceAll("-", "")}`;
		const sql = state.storage.sql;
		const log = new FamilyDeliveries(sql);
		const store = new SessionConversationStore(sql, instance.sessions);
		const replies = new QuickReplies(sql);
		const clock = vi.spyOn(Date, "now").mockReturnValue(monday);
		const original = globalThis.fetch;
		const messages: string[] = [];
		const buttons: string[][] = [];
		const run = vi.fn(async () => modelText('{"index":0,"hint":"discuss"}'));
		globalThis.fetch = async (_, init) => {
			const msg = JSON.parse(String(init?.body)).messages[0];
			messages.push(msg.text);
			buttons.push(
				msg.quickReply?.items.map((i: { action: { label: string } }) => i.action.label) ?? [],
			);
			return Response.json({ sentMessages: [{ id: crypto.randomUUID() }] });
		};
		try {
			const deliver = async (now: number, change?: () => Promise<void>) => {
				clock.mockReturnValue(now);
				log.prune(now);
				await runBriefings(
					{
						...(investigations ? { GH_IMPROVEMENT_TOKEN: "synthetic" } : {}),
						DB: db,
						LINE_ALLOWED_GROUP_ID: group,
						LINE_CHANNEL_ACCESS_TOKEN: "test",
						AI: { gateway: () => ({ run }) } as unknown as Ai,
						AI_GATEWAY_ID: "test",
					},
					log,
					store,
					replies,
					async (fn) => {
						await change?.();
						return fn();
					},
					now,
				);
			};
			await check({ group, deliver, messages, sql, store, run, buttons });
		} finally {
			clock.mockRestore();
			globalThis.fetch = original;
		}
	});
}

async function prepareWeekly(group: string, weekly = true, decline = true) {
	const repo = createBalanceRepository(db, group, () => monday + week * 6);
	const moneytree = { institution_entity_key: "sample", moneytree_account_id: 7 };
	const a = await repo.create(
		"example",
		"テスト用預金",
		{
			category: "預貯金",
			liquid: "すぐ使える",
			plan: "通常",
			holder: "",
			bank: "",
			included: true,
		},
		moneytree,
	);
	for (let i = -3; i <= 6; i++) {
		const observed = new Date(monday + i * week - 86400000).toISOString();
		await repo.sync(observed, [
			{ account_id: a.id, moneytree, balance_yen: 345678 - (decline ? i : 0) },
		]);
	}
	const settings = {
		type: "settings",
		report: true,
		version: 0,
		weekly,
		goal: { month: "2030-03", yen: 400000 },
	} as const;
	expect(await assetPanel(db, group).change("example", settings)).toBe("ok");
	return { a, repo, moneytree, settings };
}

it("adds one unpriced Monday suggestion to the morning agenda with a 30-day cooldown", async () => {
	await withMondays(async ({ group, deliver, messages, sql, run, buttons }) => {
		const { settings } = await prepareWeekly(group);
		await deliver(monday);
		expect(sql.exec("SELECT message_id FROM proposal_questions").toArray()).toHaveLength(1);
		await deliver(monday);
		await deliver(monday + week);
		expect(
			sql.exec("SELECT decision FROM family_deliveries WHERE day='2030-03-11'").one().decision,
		).toBe("suppressed");
		await deliver(monday + 4 * week);
		expect(
			await assetPanel(db, group).change("example", {
				...settings,
				version: 1,
				goal: { month: "2030-04", yen: 400000 },
			}),
		).toBe("ok");
		await deliver(monday + 5 * week);
		expect(messages).toHaveLength(4);
		expect(messages[0]).toContain("おはようございます");
		expect(messages[0]).toContain("目標期限は今月");
		expect(buttons[0]).toEqual(["役立った", "今回は不要"]);
		expect(buttons[1]).toEqual([]);
		expect(messages[0]).not.toMatch(/3週続けて|円|テスト用預金/);
		expect(messages[1]).not.toContain("3週続けて");
		expect(messages[2]).toContain("先月の純資産");
		expect(messages[2]).not.toContain("3週続けて");
		expect(messages[3]).toContain("目標期限は今月");
		expect(run).not.toHaveBeenCalled();
		expect(JSON.stringify(sql.exec("SELECT * FROM family_deliveries").toArray())).not.toMatch(
			/345678|テスト用預金|引き落とし|liquidity/,
		);
		const stored = sql
			.exec("SELECT text FROM family_outgoing ORDER BY rowid")
			.toArray()
			.map((r) => r.text);
		// Week one is 35 days old and has expired from conversation history.
		expect(stored).toEqual(messages.slice(1));
		expect(stored).not.toContain(messages[0]);
		expect(stored[1]).toContain("テスト用預金");
		expect(stored[2]).not.toContain("テスト用預金");
		expect(JSON.stringify(stored)).not.toMatch(/345678|liquidity|moneytree_account_id/);
	});
});
it("omits stale, disabled and quiet suggestions without cancelling the agenda", async () => {
	await withMondays(async ({ group, deliver, messages }) => {
		const { settings, a, repo, moneytree } = await prepareWeekly(group, false);
		await deliver(monday);
		const panel = assetPanel(db, group);
		await panel.change("test", { ...settings, version: 1, weekly: true });
		await deliver(monday + week, async () => {
			await panel.change("test", { ...settings, version: 2, weekly: false });
		});
		await panel.change("test", { ...settings, version: 3, weekly: true });
		const prefs = briefingSettings(db, group);
		await prefs.save({ ...defaults, quietTo: "09:00" });
		await deliver(monday + 2 * week);
		await prefs.save({ ...defaults, version: 1 });
		await deliver(monday + 3 * week, async () => {
			await repo.link(a.id, a.version, { ...moneytree, moneytree_account_id: 8 });
		});
		expect(messages).toHaveLength(4);
		for (const message of messages) {
			expect(message).toContain("おはようございます");
			expect(message).not.toMatch(/目標|引き落とし/);
		}
	});
});
it("keeps a topic ahead of a goal and skips a deadline already covered in the monthly report", async () => {
	await withMondays(async ({ group, deliver, messages, store, run }) => {
		await prepareWeekly(group, true, false);
		await store.append(
			{
				id: "source",
				day: "2030-03-04",
				occurredAt: monday - 7200000,
				role: "user",
				text: "予約しよう",
				speaker: "a",
			},
			"id",
			monday,
		);
		store.threads.link("source", "topic");
		const batch = await store.memoryBatch(store.claimMemory(monday, true) ?? "", monday);
		if (!batch) throw Error();
		await store.completeMemory(batch, "予約", {
			title: "旅行",
			status: "active",
			nextAction: { action: "宿を予約する", owner: null, source: "source", revisitAt: null },
		});
		run.mockResolvedValueOnce(modelText("invalid"));
		await deliver(monday);
		expect(messages[0]).not.toMatch(/宿を予約する|目標期限/);
		await deliver(monday + week);
		expect(messages[1]).toContain("宿を予約する");
		expect(messages[1]).not.toContain("目標期限");
		expect(JSON.stringify(run.mock.calls)).not.toMatch(/345678|テスト用預金/);
		await deliver(monday + 11 * 86400000);
		expect(messages[2]).toContain("純資産の目標");
		await deliver(monday + 2 * week);
		expect(messages[3]).not.toContain("目標期限");
	});
});
it("suggests reviewing an unmet goal once when no preparation takes priority", async () => {
	await withMondays(async ({ group, deliver, messages }) => {
		await prepareWeekly(group, true, false);
		await deliver(monday);
		await deliver(monday + week);
		expect(messages[0]).toContain("目標期限は今月");
		expect(messages[0]).not.toContain("円");
		expect(messages[1]).not.toContain("目標期限");
	});
});

import checksMigration from "../../migrations/0029_public_checks.sql?raw";
import { evidence, refresh } from "../../src/application/proactive/refresh";
import { publicChecks } from "../../src/infrastructure/persistence/d1/public-checks";
it("fences concurrent public refreshes and ignores expired or superseded evidence", async () => {
	await db.exec(checksMigration.replaceAll("\n", " "));
	const store = publicChecks(db, "test", "weather");
	let now = 1;
	const op = { scope: "zone", window: "morning", until: 3600000 };
	const read = vi.fn(async () => ({ expires: 500000, value: 1 }));
	const check = () =>
		refresh(
			store,
			op,
			read,
			async () => true,
			() => now,
		);
	expect((await Promise.all([check(), check()])).sort()).toEqual(["ready", "skipped"]);
	expect(read).toHaveBeenCalledOnce();
	expect(evidence(await store.load(), "zone", now)?.value).toBe(1);
	expect(evidence(await store.load(), "zone", 500000)).toBeUndefined();
	expect(evidence(await store.load(), "other", now)).toBeUndefined();
	op.window = "midday";
	const slow = async () => {
		now += 61000;
		await check();
		return { expires: 500000, value: 2 };
	};
	expect(
		await refresh(
			store,
			op,
			slow,
			async () => true,
			() => now,
		),
	).toBe("stale");
	expect(evidence(await store.load(), "zone", now)?.value).toBe(1);
	const before = await store.load();
	read.mockClear();
	op.scope = "other";
	expect(
		await refresh(
			store,
			op,
			read,
			async () => false,
			() => now,
		),
	).toBe("stale");
	expect(evidence(await store.load(), "other", now)).toBeUndefined();
	expect(evidence(await store.load(), "zone", now)?.value).toBe(1);
	expect(await store.load()).toEqual(before);
	expect(read).not.toHaveBeenCalled();
	let current = true;
	expect(
		await refresh(
			store,
			op,
			async () => {
				current = false;
				return { value: 2, expires: 500000 };
			},
			async () => current,
			() => now,
		),
	).toBe("stale");
	expect(evidence(await store.load(), "other", now)).toBeUndefined();
});
it("backs off once on network failure and never treats unpublished as confirmed", async () => {
	await db.exec(checksMigration.replaceAll("\n", " "));
	const store = publicChecks(db, "test2", "collection");
	const op = { scope: "city", window: "week", until: 3600000 };
	const fail = vi.fn(async () => {
		throw Error("offline");
	});
	const check = (now: number) =>
		refresh(
			store,
			op,
			fail,
			async () => true,
			() => now,
		);
	expect(await check(1)).toBe("failed");
	expect(await check(1000)).toBe("skipped");
	expect(await check(310000)).toBe("failed");
	expect(await check(620000)).toBe("skipped");
	expect(fail).toHaveBeenCalledTimes(2);
	op.window = "next";
	expect(
		await refresh(
			store,
			op,
			async () => null,
			async () => true,
			() => 700000,
		),
	).toBe("unpublished");
	expect(await check(800000)).toBe("skipped");
	expect(await check(3600000)).toBe("skipped");
});

import { refreshWeather, scheduleWeather, weatherFor } from "../../src/bootstrap/weather";
import { slots } from "../../src/domain/proactive/schedule";
it("reuses a single public forecast and isolates new settings", async () => {
	await db.exec(checksMigration.replaceAll("\n", " "));
	const group = "weather-test";
	await db
		.prepare("INSERT INTO public_checks VALUES(?,?,?,?)")
		.bind(
			group,
			"weather",
			1,
			JSON.stringify({
				scope: "tokyo/1",
				revision: 1,
				window: "legacy",
				status: "ready",
				next: 0,
				attempts: 1,
			}),
		)
		.run();
	const repo = briefingSettings(db, group);
	await repo.save({ ...defaults, weather: "tokyo", preparation: false, conversations: false });
	const tick = Date.parse("2030-01-01T07:30:00+09:00");
	const now = tick + 1800000;
	const p = await repo.load();
	const slot = slots(p, now)[0];
	if (!slot) throw Error("slot missing");
	const request = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
		Response.json([
			{
				reportDatetime: "2030-01-01T05:00:00+09:00",
				timeSeries: [
					{
						timeDefines: ["2030-01-01T18:00:00+09:00"],
						areas: [{ area: { code: "130010" }, pops: ["80"] }],
					},
				],
			},
		]),
	);
	vi.spyOn(Date, "now").mockReturnValue(tick);
	try {
		const run = () => refreshWeather({ DB: db, LINE_ALLOWED_GROUP_ID: group }, group, tick);
		await Promise.all([run(), run()]);
		await run();
		expect(request).toHaveBeenCalledOnce();
		expect(request.mock.calls[0]?.[0]).toBe(
			"https://www.jma.go.jp/bosai/forecast/data/forecast/130000.json",
		);
		expect((await weatherFor(db, group, p, slot, now))?.message).toContain("傘");
		await repo.save({ ...p, level: "active" });
		expect((await weatherFor(db, group, await repo.load(), slot, now))?.message).toContain("傘");
		await repo.save({ ...(await repo.load()), weather: "chiba" });
		expect(await weatherFor(db, group, await repo.load(), slot, now)).toBeUndefined();
	} finally {
		vi.restoreAllMocks();
	}
});

import { assetStore } from "../../src/infrastructure/persistence/d1/assets";
it("catches up a missed mid-month review once even after announcing the net worth deadline", async () => {
	await withMondays(async ({ group, deliver, messages }) => {
		await prepareWeekly(group);
		await deliver(monday);
		expect(messages[0]).toContain("目標期限は今月");
		await delayedFund(group);
		await deliver(monday + 2 * week);
		await deliver(monday + 3 * week);
		expect(messages[1]).toContain("計画より遅れている");
		expect(messages[1]).not.toMatch(/教育費|円/);
		expect(messages[2]).not.toContain("計画より遅れている");
	});
});
async function delayedFund(group: string) {
	await assetStore(db, group).saveFunds(
		{
			version: 0,
			goals: [
				{
					id: "sample",
					name: "教育費",
					start: "2030-01",
					month: "2030-07",
					initial: 0,
					yen: 120000,
					closed: false,
					confirmed: "2030-03",
					shares: [],
				},
			],
		},
		[],
	);
}
it("resumes deadline reminders after a catch-up if the goal has not been announced", async () => {
	await withMondays(async ({ group, deliver, messages }) => {
		await prepareWeekly(group);
		await delayedFund(group);
		await deliver(monday + 2 * week);
		await deliver(monday + 3 * week);
		expect(messages[0]).toContain("計画より遅れている");
		expect(messages[1]).toContain("目標期限は今月");
	});
});

import activityMigration from "../../migrations/0030_public_check_activity.sql?raw";
import { trackFailure } from "../../src/bootstrap/briefings";
import { LineReplyError } from "../../src/infrastructure/line/reply-sender";
import { checkCounts, recordCheck } from "../../src/infrastructure/persistence/d1/public-checks";
it("partitions each recorded slot and assigns exactly one reason per omission", async () => {
	await runInDurableObject(ns.get(ns.idFromName(crypto.randomUUID())), async (_, state) => {
		const log = new FamilyDeliveries(state.storage.sql);
		const now = Date.now();
		const slot = { kind: "morning", day: "2030-01-01", key: "one" } as const;
		log.reserve(slot, now, undefined, "empty");
		log.sent(slot);
		const bundled = { ...slot, key: "two" };
		log.reserve(bundled, now, "a", "selected");
		log.sent(bundled);
		const extra = { ...slot, key: "three", kind: "extra" as const };
		log.reserve(extra, now);
		log.sent(extra);
		log.skip({ ...extra, key: "four" }, now, "declined");
		log.skip({ ...extra, key: "five" }, now);
		const denied = { ...extra, key: "six" };
		log.reserve(denied, now, "b", "selected");
		expect(() => trackFailure(log, denied, new LineReplyError(403))).toThrow();
		const timedOut = { ...extra, key: "seven" };
		log.reserve(timedOut, now, "c", "selected");
		expect(() => trackFailure(log, timedOut, new Error("timeout"))).toThrow();
		log.skip({ ...extra, key: "eight" }, now, "failed");
		log.skip({ ...extra, key: "old" }, now - 31 * 86400000, "filtered");
		const s = log.stats(now);
		expect(s).toMatchObject({
			total: 8,
			plain: 1,
			bundled: 1,
			extra: 1,
			proposals: 1,
			rejected: 0,
			denied: 1,
			rejectionDays: 0,
			uncertain: 1,
			skipped: 3,
			empty: 1,
			unknownReason: 1,
			declined: 1,
			failed: 1,
			filtered: 0,
		});
		expect(s.plain + s.bundled + s.extra + s.skipped + s.rejected + s.denied + s.uncertain).toBe(
			s.total,
		);
		expect(s.empty + s.declined + s.unknownReason + s.failed).toBe(s.plain + s.skipped);
	});
});
it("records public checks separately by family and counts retries on the same JST day once for escalation", async () => {
	for (const stmt of activityMigration.split(";").filter((s) => s.trim()))
		await db.prepare(stmt).run();
	const now = Date.parse("2030-03-02T00:01:00+09:00");
	const note = (id: string, at: number) => recordCheck(db, "demo", "weather", id, "failed", at);
	await note("expired", now - 31 * 86400000);
	await note("a", now - 100000);
	await note("b", now - 90000);
	await note("c", now);
	await note("c", now);
	await recordCheck(db, "demo", "weather", "use/am", "reused", now);
	await recordCheck(db, "demo", "collection", "a", "unpublished", now);
	await recordCheck(db, "other", "weather", "x", "failed", now);
	expect(await checkCounts(db, "demo", now)).toEqual({
		ready: 0,
		unpublished: 1,
		stale: 0,
		failed: 3,
		failureDays: 2,
		reused: 1,
	});
});

it("keeps a late forecast separate from errors and limits the follow-up to one", async () => {
	await db.exec(checksMigration.replaceAll("\n", " "));
	for (const stmt of activityMigration.split(";").filter((s) => s.trim()))
		await db.prepare(stmt).run();
	const group = "late";
	await briefingSettings(db, group).save({ ...defaults, weather: "tokyo" });
	const time = Date.parse("2030-01-01T07:30:00+09:00");
	const clock = vi.spyOn(Date, "now");
	const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
		Response.json([
			{
				reportDatetime: "2029-12-31T17:00:00+09:00",
				timeSeries: [
					{
						timeDefines: ["2030-01-01T18:00:00+09:00"],
						areas: [{ area: { code: "130010" }, pops: ["80"] }],
					},
				],
			},
		]),
	);
	try {
		for (const min of [0, 1, 5, 10]) {
			const tick = time + min * 60000;
			clock.mockReturnValue(tick);
			await refreshWeather({ DB: db, LINE_ALLOWED_GROUP_ID: group }, group, tick);
		}
		expect(fetcher).toHaveBeenCalledTimes(2);
		expect(await checkCounts(db, group, time + 600000)).toMatchObject({
			failed: 0,
			unpublished: 2,
			ready: 0,
			failureDays: 0,
		});
	} finally {
		vi.restoreAllMocks();
	}
});

it("counts rain, quiet skies and a public outage apart from the scheduled deliveries", async () => {
	await db.exec(checksMigration.replaceAll("\n", " "));
	for (const stmt of activityMigration.split(";").filter((s) => s.trim()))
		await db.prepare(stmt).run();
	await withMondays(async ({ group, deliver, messages, run, sql }) => {
		await briefingSettings(db, group).save({
			...defaults,
			weather: "tokyo",
			preparation: false,
			conversations: false,
		});
		const send = globalThis.fetch;
		let reads = 0;
		for (const i of [0, 1, 2]) {
			const morning = monday + i * 86400000;
			const tick = morning - 1800000;
			vi.mocked(Date.now).mockReturnValue(tick);
			globalThis.fetch = async () => {
				reads++;
				if (i === 2) throw Error("unavailable");
				return Response.json([
					{
						reportDatetime: new Date(morning - 3 * 3600000).toISOString(),
						timeSeries: [
							{
								timeDefines: [new Date(morning + 10 * 3600000).toISOString()],
								areas: [{ area: { code: "130010" }, pops: [i ? "0" : "70"] }],
							},
						],
					},
				]);
			};
			const refreshOnce = () =>
				refreshWeather({ DB: db, LINE_ALLOWED_GROUP_ID: group }, group, tick);
			await refreshOnce();
			await refreshOnce();
			globalThis.fetch = send;
			await deliver(morning);
			await deliver(morning);
			await deliver(morning + 3600000);
		}
		expect(reads).toBe(3);
		expect(run).not.toHaveBeenCalled();
		expect(messages).toHaveLength(3);
		expect(messages[0]).toContain("傘");
		expect(messages.slice(1).join("")).not.toContain("傘");
		expect(new FamilyDeliveries(sql).stats(Date.now())).toMatchObject({
			total: 6,
			plain: 2,
			bundled: 1,
			extra: 0,
			skipped: 3,
			proposals: 1,
		});
		expect(await checkCounts(db, group, Date.now())).toMatchObject({
			ready: 2,
			failed: 1,
			reused: 4,
		});
	});
});

import type { Bindings } from "../../src/bootstrap/create-app";
import { processGenerationBatch } from "../../src/bootstrap/process-generation-batch";
it("replays a year-end week of legacy jobs and settings without duplicate or cross-family pushes", async () => {
	await withMondays(async ({ group, deliver, messages, run, sql }) => {
		const repo = briefingSettings(db, group);
		await repo.save({ ...defaults, preparation: false, conversations: false });
		expect((await repo.load()).weather).toBeUndefined();
		await repo.save({ ...(await repo.load()), weather: "tokyo" });
		await repo.save({ ...(await repo.load()), weather: "off" });
		expect(await repo.load()).not.toHaveProperty("weather");
		const row = await db
			.prepare("SELECT settings FROM family_briefings WHERE group_id=?")
			.bind(group)
			.first<string>("settings");
		expect(JSON.parse(row ?? "null")).not.toHaveProperty("weather");
		const now = Date.parse("2030-12-30T08:00:00+09:00");
		const calls = vi.fn(deliver);
		const bindings = {
			DB: db,
			LINE_ALLOWED_GROUP_ID: group,
			CONVERSATIONS: { idFromName: () => group, get: () => ({ runBriefings: calls }) },
		} as unknown as Bindings;
		for (let day = 0; day < 7; day++) {
			const tick = now + 86400000 * day;
			vi.mocked(Date.now).mockReturnValue(tick);
			const old = { type: "briefing", groupId: group, tick };
			const ack = vi.fn();
			const retry = vi.fn();
			const messages = [
				old,
				old,
				{ ...old, groupId: "different" },
				{ ...old, type: "weather-check" },
			].map((body) => ({ body, ack, retry }));
			await processGenerationBatch({ messages } as unknown as MessageBatch<unknown>, bindings);
			expect(ack).toHaveBeenCalledTimes(4);
			expect(retry).not.toHaveBeenCalled();
		}
		expect(calls).toHaveBeenCalledTimes(14);
		expect(messages).toHaveLength(7);
		expect(messages[2]).toContain("01/01");
		expect(run).not.toHaveBeenCalled();
		expect(new FamilyDeliveries(sql).stats(Date.now())).toMatchObject({
			total: 7,
			plain: 7,
			disabled: 7,
		});
	});
});
it("does not adopt a forecast when the family switches regions during the fetch", async () => {
	await db.exec(checksMigration.replaceAll("\n", " "));
	await withMondays(async ({ group, deliver, messages }) => {
		const repo = briefingSettings(db, group);
		await repo.save({ ...defaults, weather: "tokyo", conversations: false, preparation: false });
		const earlier = await repo.load();
		const send = globalThis.fetch;
		const tick = monday - 1800000;
		vi.mocked(Date.now).mockReturnValue(tick);
		globalThis.fetch = async () => {
			await repo.save({ ...earlier, weather: "chiba" });
			return Response.json([
				{
					reportDatetime: new Date(monday - 10800000).toISOString(),
					timeSeries: [
						{
							timeDefines: [new Date(monday + 10 * 3600000).toISOString()],
							areas: [{ area: { code: "130010" }, pops: ["90"] }],
						},
					],
				},
			]);
		};
		await refreshWeather({ DB: db, LINE_ALLOWED_GROUP_ID: group }, group, tick);
		globalThis.fetch = send;
		expect((await publicChecks(db, group, "weather").load())?.status).toBe("stale");
		await deliver(monday);
		expect(messages[0]).not.toContain("傘");
		expect(messages).toHaveLength(1);
	});
});

it("recovers a transient outage before the morning briefing and tracks the 80% evening rain separately", async () => {
	await db.exec(checksMigration.replaceAll("\n", " "));
	for (const stmt of activityMigration.split(";").filter((s) => s.trim()))
		await db.prepare(stmt).run();
	await withMondays(async ({ group, deliver, messages, sql }) => {
		await briefingSettings(db, group).save({ ...defaults, weather: "tokyo" });
		const morning = Date.parse("2031-12-31T08:00:00+09:00");
		const send = globalThis.fetch;
		let reads = 0;
		globalThis.fetch = async () => {
			if (++reads <= 2) throw Error("temporary outage");
			return Response.json([
				{
					reportDatetime: "2031-12-31T05:00:00+09:00",
					timeSeries: [
						{
							timeDefines: ["2031-12-31T18:00:00+09:00"],
							areas: [{ area: { code: "130010" }, pops: ["80"] }],
						},
					],
				},
			]);
		};
		for (const min of [30, 25, 20, 15, 10, 5]) {
			const tick = morning - min * 60000;
			vi.mocked(Date.now).mockReturnValue(tick + 400);
			const post = vi.fn();
			const prefs = await briefingSettings(db, group).load();
			await scheduleWeather(
				db,
				{ send: post } as unknown as Queue,
				group,
				tick,
				prefs,
				(slot, at) => new FamilyDeliveries(sql).available(slot, prefs, at),
			);
			if (post.mock.calls.length)
				await refreshWeather({ DB: db, LINE_ALLOWED_GROUP_ID: group }, group, tick);
		}
		globalThis.fetch = send;
		expect(reads).toBe(3);
		await deliver(morning);
		await deliver(morning);
		expect(messages).toHaveLength(1);
		expect(messages[0]).toContain("18〜24時の降水確率が80%");
		expect(new FamilyDeliveries(sql).weatherTrace(morning)).toMatchObject({
			reason: "selected",
			status: "sent",
			revision: 6,
		});
	});
});

it("proposes a due action once in its own thread without executing the job", async () => {
	await withMondays(async ({ deliver, sql, store, run, messages, buttons }) => {
		const due = monday + 3600000;
		await store.append(
			{
				id: "original",
				day: "2030-03-04",
				occurredAt: monday - 7200000,
				role: "user",
				text: "今度の展示に必要な物を調べたい",
				speaker: "a",
			},
			"ev",
			monday,
		);
		store.threads.link("original", "exhibit");
		const batch = await store.memoryBatch(store.claimMemory(monday, true) ?? "", monday);
		if (!batch) throw Error();
		await store.completeMemory(batch, "展示", {
			title: "展示",
			status: "active",
			nextAction: {
				action: "展示に必要な物を確認",
				owner: null,
				source: "original",
				revisitAt: due,
			},
		});
		run.mockResolvedValueOnce(modelText('{"index":0,"hint":"job"}')).mockResolvedValueOnce(
			Response.json({
				candidates: [
					{
						finishReason: "STOP",
						content: {
							role: "model",
							parts: [
								{
									functionCall: {
										name: "plan_job",
										args: { goal: "展示の準備", steps: [{ kind: "lists" }, { kind: "tasks" }] },
									},
								},
							],
						},
					},
				],
			}),
		);
		await Promise.all([deliver(due), deliver(due)]);
		await deliver(due);
		await deliver(due + 3600000);
		expect(run).toHaveBeenCalledTimes(2);
		expect(messages).toHaveLength(1);
		expect(messages[0]).toContain("展示の準備");
		expect(buttons[0]).toContain("今回だけ実行");
		expect(sql.exec("SELECT 1 FROM research_jobs").toArray()).toHaveLength(0);
		expect(store.threads.jobs.canSuggest("other", due + 3600000)).toBe(false);
		const { payload } = sql
			.exec<{ payload: string }>("SELECT payload FROM quick_replies LIMIT 1")
			.one();
		const { origin, request } = JSON.parse(payload);
		expect(request).toMatchObject({ source: "original", proactive: true });
		expect(store.threads.anchor(origin)).toBe("exhibit");
	});
});

it.each([400, 503])(
	"only releases a combined collection warning on confirmed rejection %i",
	async (status) => {
		const group = "C".padEnd(33, status === 400 ? "f" : "e");
		const evening = Date.parse("2030-12-30T21:00:00+09:00");
		const morning = evening + 11 * 3600000;
		await briefingSettings(db, group).save({ ...defaults, evening: true, level: "quiet" });
		await db
			.prepare("INSERT OR REPLACE INTO garbage_schedule(id,config_json) VALUES(1,?)")
			.bind(
				JSON.stringify({
					validFrom: "2030-04-01",
					validThrough: "2031-03-31",
					rules: [],
					overrides: {},
				}),
			)
			.run();
		await runInDurableObject(ns.get(ns.idFromName(crypto.randomUUID())), async (instance) => {
			const clock = vi.spyOn(Date, "now").mockReturnValue(evening);
			const original = globalThis.fetch;
			const sent = vi
				.fn<typeof fetch>()
				.mockResolvedValueOnce(new Response("", { status }))
				.mockResolvedValueOnce(Response.json({ sentMessages: [{ id: "morning" }] }));
			Object.defineProperty(instance, "env", {
				configurable: true,
				value: { DB: db, LINE_ALLOWED_GROUP_ID: group, LINE_CHANNEL_ACCESS_TOKEN: "fixture" },
			});
			globalThis.fetch = sent;
			try {
				await expect(instance.runBriefings(evening)).rejects.toThrow();
				await instance.runBriefings(evening);
				clock.mockReturnValue(morning);
				await instance.runBriefings(morning);
				expect(sent).toHaveBeenCalledTimes(2);
				expect(String(sent.mock.calls[0]?.[1]?.body)).toContain("特別日程は未確認");
				expect(String(sent.mock.calls[1]?.[1]?.body).includes("特別日程は未確認")).toBe(
					status === 400,
				);
			} finally {
				globalThis.fetch = original;
				clock.mockRestore();
			}
		});
	},
);

import { weatherAtRevision } from "../../src/infrastructure/persistence/d1/public-checks";
it("matches a weather fetch by its recorded revision even across a failed refresh", async () => {
	for (const stmt of activityMigration.split(";").filter((s) => s.trim()))
		await db.prepare(stmt).run();
	await db.exec(checksMigration.replaceAll("\n", " "));
	const group = "match";
	const store = publicChecks(db, group, "weather");
	const now = Date.now();
	const op = { scope: "zone", window: "a", until: now + 900000 };
	await refresh(
		store,
		op,
		async () => ({ value: "forecast", expires: op.until }),
		async () => true,
	);
	await refresh(
		store,
		{ ...op, window: "b" },
		async () => {
			throw Error("synthetic");
		},
		async () => true,
	);
	const state = await store.load();
	expect(state?.status).toBe("failed");
	expect(state?.evidence?.revision).toBe(2);
	expect((await weatherAtRevision(db, group, state?.evidence?.revision))?.outcome).toBe("ready");
	expect((await weatherAtRevision(db, group, state?.revision))?.outcome).toBe("failed");
	expect(await weatherAtRevision(db, group, 1)).toBeNull();
	expect(await weatherAtRevision(db, "other-family", 2)).toBeNull();
});
it("counts only confirmed LINE rejections on distinct JST dates and offers investigation once", async () => {
	await withMondays(async ({ sql, deliver, messages }) => {
		const log = new FamilyDeliveries(sql);
		const slot = { key: "rain", kind: "morning" as const, day: "2030-03-03" };
		const midnight = monday - 8 * 3600000 - 86400000;
		for (const status of [401, 403]) {
			const denied = { ...slot, key: String(status) };
			log.reserve(denied, midnight - (status - 400) * 86400000);
			expect(() => trackFailure(log, denied, new LineReplyError(status))).toThrow();
		}
		expect(log.stats(monday)).toMatchObject({ rejectionDays: 0, denied: 2 });
		log.reserve(slot, midnight + 60000, "weather/fixture", "selected");
		log.traceWeather(slot, { revision: 2, reason: "selected" });
		log.rejected(slot);
		const evening = { ...slot, kind: "evening" as const, key: "evening" };
		log.reserve(evening, midnight + 20 * 3600000);
		log.rejected(evening);
		log.reserve({ ...slot, key: "unknown" }, midnight - 60000);
		log.skip({ ...slot, key: "quiet" }, midnight - 60001, "disabled");
		expect(log.stats(monday)).toMatchObject({
			rejectionDays: 1,
			weatherRejected: 1,
			otherRejected: 1,
			uncertain: 1,
		});
		const other = { ...slot, key: "other" };
		log.reserve(other, midnight - 120000);
		log.rejected(other);
		expect(log.stats(monday)).toMatchObject({
			rejectionDays: 2,
			rejected: 3,
			weatherRejected: 1,
			otherRejected: 1,
		});
		await deliver(monday);
		await deliver(monday);
		expect(messages).toHaveLength(1);
		expect(messages[0]).toContain("送信を拒否");
		expect(messages[0]).not.toContain("天気");
	}, true);
});

it("offers a traceable monthly investigation once after an unfulfilled asset follow-up", async () => {
	await withMondays(async ({ store, sql, deliver, messages, run }) => {
		const { reviews } = store;
		const current = crypto.randomUUID();
		const other = crypto.randomUUID();
		function addPair(suffix: string, observed: { assets?: 0 }) {
			for (const [id, role] of [
				[`first${suffix}`, "user"],
				[`answer:first${suffix}`, "assistant"],
				[`next${suffix}`, "user"],
			] as const) {
				sql.exec(
					"INSERT INTO family_messages(id,event_id,day,at,role) VALUES(?,?,?,?,?)",
					id,
					id,
					"2030-03-04",
					monday - 60000,
					role,
				);
				sql.exec("INSERT INTO thread_members(message_id,thread) VALUES(?,'t')", id);
			}
			reviews.start(`first${suffix}`, "read", "direct", true, undefined, undefined, current);
			reviews.assetResult(`first${suffix}`, "available");
			reviews.sending(`first${suffix}`);
			reviews.accepted(`first${suffix}`, false, false);
			reviews.start(
				`next${suffix}`,
				"respond",
				"continuation",
				true,
				`answer:first${suffix}`,
				undefined,
				current,
			);
			reviews.classify([{ source: `next${suffix}`, expected: "assets" }]);
			reviews.sending(`next${suffix}`);
			reviews.accepted(`next${suffix}`, false, true, observed);
		}
		addPair("missing", {});
		expect(reviews.analysis(monday, current)).toBeNull();
		addPair("checked", {});
		reviews.assetResult("nextchecked", "limited");
		expect(reviews.analysis(monday, current)).toEqual({ evaluated: 1, missed: 0 });
		expect(reviews.analysis(monday)).toBeNull();
		expect(reviews.analysis(monday, other)).toBeNull();
		sql.exec("UPDATE turn_reviews SET release=? WHERE source='firstchecked'", other);
		expect(reviews.analysis(monday, current)).toBeNull();
		sql.exec(
			"UPDATE turn_reviews SET release=?,analysis_criteria='past' WHERE source='firstchecked'",
			current,
		);
		expect(reviews.analysis(monday, current)).toBeNull();
		expect(reviews.secretary(monday)?.assetFollowups).toBe(0);
		addPair("one", { assets: 0 });
		expect(reviews.secretary(monday)?.assetFollowups).toBe(1);
		expect(reviews.repeatedIssues(monday, current)).toEqual([]);
		addPair("two", { assets: 0 });
		expect(reviews.repeatedIssues(monday, current)).toEqual(["improvement:analysis"]);
		expect(reviews.repeatedIssues(monday, other)).toEqual([]);
		expect(reviews.repeatedIssues(monday, "")).toEqual([]);
		sql.exec("UPDATE turn_reviews SET release=? WHERE source='firstone'", other);
		expect(reviews.repeatedIssues(monday, current)).toEqual([]);
		sql.exec("UPDATE turn_reviews SET release=? WHERE source='firstone'", current);
		expect(reviews.analysis(monday, current)).toEqual({ evaluated: 2, missed: 2 });
		expect(reviews.secretary(monday)?.assetFollowups).toBe(2);
		expect(reviews.areas(monday)?.find((row) => row.area === "assets")?.unused).toBe(2);
		expect(reviews.areas(monday, true)?.some((row) => row.unused)).toBe(false);
		await deliver(monday);
		expect(messages[0]).toContain("支出の追加質問");
		const row = sql
			.exec<{ line_id: string }>(
				"SELECT line_id FROM thread_members JOIN proposal_questions USING(message_id) WHERE review_slot IS NOT NULL",
			)
			.one();
		expect(reviews.investigationKey(row.line_id, monday)).toBe("improvement:analysis");
		const hint = () => reviews.investigationHint(row.line_id, monday);
		expect(hint()).toBeUndefined();
		for (const [id, role] of [
			["answer:nextone", "assistant"],
			["clarify", "user"],
		] as const) {
			sql.exec(
				"INSERT INTO family_messages(id,event_id,day,at,role) VALUES(?,?,?,?,?)",
				id,
				id,
				"2030-03-04",
				monday - 20000,
				role,
			);
			sql.exec("INSERT INTO thread_members(message_id,thread) VALUES(?,'t')", id);
		}
		reviews.start(
			"clarify",
			"respond",
			"continuation",
			false,
			"answer:nextone",
			undefined,
			undefined,
			"initiative",
		);
		reviews.sending("clarify");
		reviews.accepted("clarify", false, true);
		expect(hint()).toBe("initiative");
		expect(reviews.secretary(monday)?.assetFollowups).toBe(2);
		sql.exec("UPDATE family_messages SET at=? WHERE id='clarify'", monday + 1);
		expect(hint()).toBeUndefined();
		sql.exec("UPDATE family_messages SET at=? WHERE id='clarify'", monday - 10000);
		sql.exec("DELETE FROM family_messages WHERE id='answer:nextone'");
		expect(hint()).toBeUndefined();
		expect(JSON.stringify(run.mock.calls)).not.toContain("answer:first");
		await deliver(monday + 86400000);
		expect(messages.filter((t) => t.includes("支出の追加質問"))).toHaveLength(1);
		sql.exec("DELETE FROM family_messages WHERE id='answer:firsttwo'");
		expect(reviews.analysis(monday, current)).toEqual({ evaluated: 1, missed: 1 });
		expect(reviews.repeatedIssues(monday, current)).toEqual([]);
	}, true);
});

it("installs the optional review column on existing stores once without backfilling corrections", async () => {
	await runInDurableObject(ns.get(ns.idFromName(crypto.randomUUID())), async (instance, state) => {
		const sql = state.storage.sql;
		const open = () => new SessionConversationStore(sql, instance.sessions);
		const first = open();
		sql.exec(
			"INSERT INTO family_messages(id,event_id,day,at,role) VALUES('old','event','2030-03-04',?,'user')",
			monday,
		);
		first.reviews.start("old", "respond", "direct", false);
		sql.exec("UPDATE turn_reviews SET analysis_criteria='different-model' WHERE source='old'");
		first.reviews.classify([{ source: "old", expected: "assets" }]);
		expect(
			sql.exec("SELECT expected,analysis_criteria FROM turn_reviews WHERE source='old'").one(),
		).toEqual({ expected: "assets", analysis_criteria: null });
		sql.exec("ALTER TABLE turn_reviews DROP COLUMN reply_gap");
		sql.exec("DELETE FROM schema_steps WHERE name='review-reply-gap'");
		for (let i = 0; i < 2; i++) {
			open();
			expect(sql.exec("SELECT reply_gap FROM turn_reviews WHERE source='old'").one()).toEqual({
				reply_gap: null,
			});
			expect(
				sql.exec("SELECT name FROM schema_steps WHERE name='review-reply-gap'").toArray(),
			).toHaveLength(1);
		}
	});
});

it("requires distinct verified replies or observable misses and forgets withdrawn evidence", async () => {
	await withMondays(async ({ store, sql }) => {
		const release = crypto.randomUUID();
		const { reviews } = store;
		const evidence = () => reviews.repeatedIssues(monday, release);
		function add(id: string, role = "user") {
			sql.exec(
				"INSERT INTO family_messages(id,event_id,day,at,role) VALUES(?,?,?,?,?)",
				id,
				id,
				"2030-03-04",
				monday - 60000,
				role,
			);
			sql.exec("INSERT INTO thread_members(message_id,thread) VALUES(?,'t')", id);
		}
		for (const id of ["a", "b"]) {
			add(id);
			reviews.start(id, "respond", "direct", false, undefined, undefined, release);
			reviews.sending(id);
			reviews.accepted(id, false, true);
			add(`answer:${id}`, "assistant");
			for (const suffix of ["1", "2"]) {
				const next = id + suffix;
				add(next);
				reviews.start(
					next,
					"respond",
					"continuation",
					false,
					`answer:${id}`,
					undefined,
					release,
					"context",
				);
				reviews.sending(next);
				reviews.accepted(next, false, true);
			}
			expect(evidence()).toEqual(id === "a" ? [] : ["improvement:context"]);
		}
		sql.exec("UPDATE turn_reviews SET reply_gap='initiative' WHERE reply_gap IS NOT NULL");
		expect(evidence()).toEqual(["improvement:initiative"]);
		sql.exec("DELETE FROM family_messages WHERE id='answer:b'");
		expect(evidence()).toEqual([]);
		for (const id of ["passive", "silent", "used", "unused"]) {
			add(id);
			const plain = id === "used" || id === "unused";
			reviews.start(
				id,
				plain ? "respond" : "observe",
				id === "passive" ? "passive" : "direct",
				false,
				undefined,
				undefined,
				release,
			);
			reviews.classify([{ source: id, expected: "calendar" }]);
			if (plain) {
				reviews.sending(id);
				reviews.accepted(id, false, true, { calendar: id === "used" ? 1 : 0 });
			}
			expect(evidence()).toEqual(id === "unused" ? ["improvement:area:calendar"] : []);
		}
		sql.exec("UPDATE turn_reviews SET delivery='unknown' WHERE source='unused'");
		expect(evidence()).toEqual([]);
	});
});

import { automaticSpecification } from "../../src/application/improvements/investigation";
it.each(["candidate", "selection", "restore", "offer", "area:assets"])(
	"requires two grounded %s misses, preserves one primary issue and retracts cancelled evidence",
	async (kind) => {
		await withMondays(async ({ store, sql }) => {
			const release = crypto.randomUUID();
			const { reviews } = store;
			function pair(id: string, thread: string, offset: number) {
				for (const name of [id, `answer:${id}`]) {
					sql.exec(
						"INSERT INTO family_messages(id,event_id,day,at,role) VALUES(?,?,?,?,?)",
						name,
						name,
						"2030-03-04",
						monday - offset,
						name === id ? "user" : "assistant",
					);
					sql.exec("INSERT INTO thread_members(message_id,thread) VALUES(?,?)", name, thread);
				}
				reviews.start(id, "respond", "direct", false, undefined, undefined, release);
				reviews.sending(id);
			}
			const evidence = () => reviews.repeatedIssues(monday, release);
			for (const key of ["a", "b"]) {
				const first = `private-original-${key}`;
				const bad = `private-miss-${key}`;
				pair(first, "wanted", 4000000);
				reviews.assetResult(first, "available", {
					origin: first,
					view: "spending",
					month: "2029-10",
				});
				reviews.accepted(first, false, false);
				const correction = kind === "candidate" || kind === "selection";
				pair(bad, correction ? "unrelated" : "wanted", 3500000);
				reviews.routing(bad, kind === "candidate" ? [] : ["wanted"]);
				reviews.classify([{ source: bad, expected: "assets" }]);
				if (!correction) reviews.resuming(bad, first);
				if (kind === "restore")
					reviews.assetResult(bad, "available", {
						origin: first,
						view: "spending",
						month: "2029-11",
					});
				reviews.accepted(
					bad,
					false,
					true,
					kind === "offer" ? {} : { assets: kind === "restore" ? 1 : 0 },
				);
				if (correction) {
					for (const suffix of ["1", "2"]) {
						const id = `fix-${key}${suffix}`;
						pair(id, "wanted", 1000);
						reviews.routing(id, undefined, { wrong: bad, target: first });
						reviews.accepted(id, false, true);
					}
				}
				if (key === "a") expect(evidence()).toEqual([]);
			}
			expect(evidence()).toEqual([`improvement:${kind}`]);
			const spec = automaticSpecification(evidence()[0] ?? "");
			expect(spec).toContain("架空");
			expect(spec).not.toMatch(/private-|wanted|2029-/);
			sql.exec("DELETE FROM family_messages WHERE id='private-miss-a'");
			expect(evidence()).toEqual([]);
		});
	},
);

it("links each delivered agenda item and drops the references with its message", async () => {
	await withMondays(async ({ store, sql }) => {
		const id = "sample-agenda";
		await store.appendAssistant(`push:${id}`, "架空の予定", monday, id, "agenda");
		const kinds = ["list_tasks", "list_tasks", "read_family_calendar", "get_garbage_schedule"];
		for (let n = 0; n < 2; n++) store.threads.linkNotice(id, "2030-03-04", kinds);
		const sources = (topic: string) => store.threads.noticeTargets(topic, id, monday);
		expect(sources("other")).toEqual([]);
		expect(sources("agenda").map((s) => s.kind)).toEqual(kinds);
		expect(store.threads.collectionDay("agenda", id, monday)).toBe("2030-03-04");
		sql.exec("DELETE FROM family_messages WHERE id=?", `push:${id}`);
		expect(sources("agenda")).toEqual([]);
	});
});
it("counts a discarded unsupported answer once per delivered suggestion only on this release", async () => {
	await withMondays(async ({ store, sql }) => {
		const release = crypto.randomUUID();
		const evidence = () => store.reviews.repeatedIssues(monday, release);
		const reviews = store.reviews;
		for (const id of ["case1", "retry", "case2"]) {
			for (const [message, role] of [
				[id, "user"],
				[`answer:${id}`, "assistant"],
			] as const) {
				sql.exec(
					"INSERT INTO family_messages(id,event_id,day,at,role) VALUES(?,?,?,?,?)",
					message,
					message,
					"2030-03-04",
					monday - 5000,
					role,
				);
				sql.exec("INSERT INTO thread_members(message_id,thread) VALUES(?,'case')", message);
			}
			reviews.start(id, "read", "direct", false, undefined, undefined, release);
			reviews.sending(id);
			reviews.accepted(id, false, false);
			const origin = id === "retry" ? "case1" : id;
			reviews.assetResult(id, "available", { month: "2030-03", view: "spending", origin });
			reviews.rememberTargets(
				`answer:${id}`,
				id,
				new Set(["read_family_assets", "list_collections"]),
				false,
			);
			reviews.trace(id, {
				...conversationLog().trace,
				ungrounded: true,
				stop: id === "case2" ? "search" : "plain",
				purpose: "advice",
				topic: "matched",
				reads: id === "case2" ? { search: ["selected", "returned", "included"] } : {},
			});
			expect(evidence()).toEqual(id === "case2" ? ["improvement:grounding"] : []);
		}
		expect(reviews.repeatedIssues(monday, crypto.randomUUID())).toEqual([]);
		sql.exec(
			"UPDATE turn_reviews SET trace=json_set(trace,'$.failure','read') WHERE source='case2'",
		);
		expect(evidence()).toEqual([]);
		sql.exec("UPDATE turn_reviews SET trace=json_remove(trace,'$.failure') WHERE source='case2'");
		expect(evidence()).toEqual(["improvement:grounding"]);
		sql.exec(
			"UPDATE turn_reviews SET trace=json_remove(trace,'$.reads.search') WHERE source='case2'",
		);
		expect(evidence()).toEqual([]);
		sql.exec("UPDATE turn_reviews SET trace=json_set(trace,'$.stop','plain') WHERE source='case2'");
		expect(evidence()).toEqual(["improvement:grounding"]);
		sql.exec("DELETE FROM family_messages WHERE id='answer:case1'");
		expect(evidence()).toEqual(["improvement:grounding"]);
		sql.exec("DELETE FROM family_messages WHERE id='case1'");
		expect(evidence()).toEqual([]);
	});
});

it.each([
	{ start: 12, duration: 6, interval: "12〜18時" },
	{ start: 14, duration: 2, interval: "14〜16時" },
])(
	"SK29 refreshes at publication and delivers one changed action for an overlapping event in $interval",
	async ({ start, duration, interval }) => {
		await db.exec(checksMigration.replaceAll("\n", " "));
		for (const statement of activityMigration.split(";").filter((s) => s.trim()))
			await db.prepare(statement).run();
		await withMondays(async ({ group, deliver, messages, sql, run }) => {
			const at = (hour: number) => Date.parse("2031-06-03T00:00:00+09:00") + hour * 3600000;
			let transport = "自転車";
			const calendar = vi
				.spyOn(await import("../../src/bootstrap/shared-calendar"), "sharedCalendar")
				.mockReturnValue({
					list: async () => ({
						events: [
							{
								title: `${transport}で通院`,
								occurrence: "visit",
								start: "2031-06-03 15:00",
								endExclusive: "2031-06-03 16:00",
								allDay: false,
							},
						],
						truncated: false,
					}),
				});
			const forecast = vi
				.spyOn(await import("../../src/infrastructure/public/weather"), "readWeather")
				.mockResolvedValueOnce({
					issued: at(5),
					rain: [{ at: at(12), chance: 0 }],
					temperatures: [],
				})
				.mockResolvedValue({
					issued: at(11),
					rain: [
						{ at: at(start), chance: 90, ...(duration === 6 ? {} : { end: at(start + duration) }) },
					],
					temperatures: [],
				});
			try {
				await briefingSettings(db, group).save({ ...defaults, weather: "tokyo" });
				run.mockImplementation(async () => modelText('{"index":0,"hint":"prepare"}'));
				vi.mocked(Date.now).mockReturnValue(at(7.5));
				await refreshWeather({ DB: db, LINE_ALLOWED_GROUP_ID: group }, group, at(7.5));
				await deliver(at(8));
				expect(messages[0]).toContain("通院");
				expect(messages[0]).not.toMatch(/降水|雨/);
				const queue: unknown[] = [];
				const tick = at(11);
				vi.mocked(Date.now).mockReturnValue(tick);
				const bindings = {
					DB: db,
					LINE_ALLOWED_GROUP_ID: group,
					LINE_CHANNEL_ACCESS_TOKEN: "test",
					JOBS_QUEUE: { send: async (job: unknown) => queue.push(job) },
					CONVERSATIONS: { idFromName: () => group, get: () => ({ runBriefings: deliver }) },
				} as unknown as Bindings;
				const { scheduleBriefings } = await import("../../src/bootstrap/briefings");
				await scheduleBriefings(bindings, new FamilyDeliveries(sql), tick);
				expect(queue).toHaveLength(1);
				expect(queue[0]).toMatchObject({ type: "weather-check" });
				const retry = vi.fn();
				const jobs = [...queue, ...queue].map((body) => ({ body, ack: vi.fn(), retry }));
				await processGenerationBatch(
					{ messages: jobs } as unknown as MessageBatch<unknown>,
					bindings,
				);
				expect(retry).not.toHaveBeenCalled();
				expect(forecast).toHaveBeenCalledTimes(2);
				expect(messages).toHaveLength(2);
				expect(messages[1]).toContain("15:00");
				expect(messages[1]).toContain("通院");
				expect(messages[1]).toContain(interval);
				expect(messages[1]).toContain("交通手段");
				expect(messages[1]).not.toMatch(/強い雨|14時から/);
				transport = "バス";
				await deliver(at(13));
				expect(messages).toHaveLength(2);
			} finally {
				calendar.mockRestore();
				forecast.mockRestore();
			}
		});
	},
);
import { holidayUrl } from "../../src/application/reminder/collection-check";
import { collectionDays } from "../../src/application/reminder/garbage-reminder";
import {
	checkCollection,
	collectionStore,
	currentCollectionReply,
	holidayReference,
} from "../../src/bootstrap/collection-check";
it("SK30 shares a verified item transfer with the evening, morning, dated reply and schedule reads", async () => {
	await db.exec(checksMigration.replaceAll("\n", " "));
	for (const statement of activityMigration.split(";").filter((s) => s.trim()))
		await db.prepare(statement).run();
	await withMondays(async ({ group, deliver, messages }) => {
		const at = (date: string, hour: number) =>
			Date.parse(`${date}T00:00:00+09:00`) + hour * 3600000;
		const from = "2031-12-31";
		const to = "2032-01-02";
		const eve = "2031-12-30";
		await briefingSettings(db, group).save({
			...defaults,
			evening: true,
			locationVersion: 1,
			municipality: "練馬区",
			district: "架空1丁目",
		});
		await db
			.prepare("INSERT OR REPLACE INTO garbage_schedule(id,config_json) VALUES(1,?)")
			.bind(
				JSON.stringify({
					validFrom: "2031-04-01",
					validThrough: "2032-03-31",
					overrides: {},
					rules: ["紙", "缶"].map((label) => ({ label, weekday: 3 })),
				}),
			)
			.run();
		const read = vi.fn(async (year: number, scope: string) => {
			expect(year).toBe(2031);
			expect(scope).toMatch(/^2031\//);
			return {
				scope,
				source: holidayUrl as typeof holidayUrl,
				othersUnchanged: true as const,
				moves: [{ label: "紙", includes: ["段ボール"], from, to }],
			};
		});
		const tick = at(eve, 7);
		vi.mocked(Date.now).mockReturnValue(tick);
		const bindings = { DB: db, LINE_ALLOWED_GROUP_ID: group };
		expect(await checkCollection(bindings, group, tick, "run", read)).toBe("ready");
		expect(read).toHaveBeenCalledOnce();
		const reply = await currentCollectionReply(bindings, group, from);
		expect(reply?.text).toContain("缶");
		expect(reply?.text).toContain("紙（段ボールを含む）");
		expect(reply?.text).toContain(to);
		expect((await holidayReference(bindings, group, from))?.url).toBe(holidayUrl);
		const schedule = await collectionStore(db, group).load();
		expect(schedule && collectionDays(schedule, tick).days).toMatchObject([
			{ date: from, labels: ["缶"], source: holidayUrl },
			{ date: to, labels: ["紙"], source: holidayUrl },
			{ date: "2032-01-07", labels: ["紙", "缶"] },
		]);
		for (const t of [at(eve, 21), at(eve, 23), at(from, 8), at(to, 8), at(to, 8)]) await deliver(t);
		expect(messages).toHaveLength(3);
		expect(messages[0]).toContain("缶");
		expect(messages[0]).toContain(`${to}に振替`);
		expect(messages[1]).toContain("・缶");
		expect(messages[1]).not.toContain("・紙");
		expect(messages[2]).toContain("・紙");
		expect(messages[2]).not.toContain("・缶");
	});
});
import { dispatchReminders } from "../../src/bootstrap/dispatch-reminders";
import { FamilyNotifications } from "../../src/bootstrap/family-notifications";
async function replayDue(
	group: string,
	store: SessionConversationStore,
	sql: SqlStorage,
	now: number,
) {
	vi.mocked(Date.now).mockReturnValue(now);
	const queue: { body: unknown }[] = [];
	const bindings = {
		DB: db,
		LINE_ALLOWED_GROUP_ID: group,
		LINE_CHANNEL_ACCESS_TOKEN: "test",
		JOBS_QUEUE: { sendBatch: async (batch: { body: unknown }[]) => queue.push(...batch) },
		CONVERSATIONS: {
			idFromName: () => group,
			get: () =>
				new FamilyNotifications(
					() => bindings,
					store,
					new QuickReplies(sql),
					async (fn) => fn(),
				),
		},
	} as unknown as Bindings;
	await dispatchReminders(now, bindings);
	expect(queue).toHaveLength(1);
	const retry = vi.fn();
	const jobs = [...queue, ...queue].map(({ body }) => ({ body, retry, ack: vi.fn() }));
	await processGenerationBatch({ messages: jobs } as unknown as MessageBatch<unknown>, bindings);
	expect(retry).not.toHaveBeenCalled();
	await dispatchReminders(now + 300000, bindings);
	expect(queue).toHaveLength(1);
}
it("SK31 publishes just the changed preparation from a new edition and keeps an independent reminder", async () => {
	await withMondays(async ({ group, deliver, messages, sql, store }) => {
		const tick = Date.parse("2031-06-05T08:00:00+09:00");
		await briefingSettings(db, group).save({ ...defaults, evening: true });
		const repo = createReminderRepository(db);
		await repo.create(group, "pharmacy", "薬局へ行く", { kind: "once", at: tick + 10 * 3600000 });
		sql.exec(
			"INSERT INTO threads(id,created_at,last_message_at) VALUES ('trip',?,?)",
			tick - 86400000,
			tick - 86400000,
		);
		sql.exec("INSERT INTO spaces VALUES ('s','学校',?)", tick - 86400000);
		sql.exec("INSERT INTO documents VALUES ('checklist','s')");
		sql.exec(
			"INSERT INTO document_revisions VALUES('checklist',1,'a',1,NULL,?,'校外学習',?)",
			tick - 86400000,
			"- [ ] 弁当\n- [x] 水筒",
		);
		sql.exec(
			"INSERT INTO document_revisions VALUES('checklist',2,'b',1,'a',?,'給食に変更',?)",
			tick - 3600000,
			"- [x] 水筒\n- [ ] 雨具",
		);
		sql.exec("INSERT INTO revision_sources VALUES('b','trip',NULL)");
		await deliver(tick);
		expect(messages[0]).toContain("校外学習");
		expect(messages[0]).toContain("第1版から第2版");
		expect(messages[0]).toContain("弁当は準備リストから外れました");
		expect(messages[0]).toContain("雨具が追加されました");
		expect(messages[0]).not.toContain("水筒");
		expect(sql.exec("SELECT parent FROM revision_prompts").one().parent).toBe("b");
		expect(store.threads.jobs.documents.latest("checklist")?.markdown).toBe(
			"- [x] 水筒\n- [ ] 雨具",
		);
		await replayDue(group, store, sql, tick + 10 * 3600000);
		await deliver(tick + 13 * 3600000);
		expect(messages).toHaveLength(3);
		expect(messages[1]).toContain("🔔 薬局へ行く");
		expect(messages[2]).not.toMatch(/弁当|水筒|雨具/);
	});
});
it("SK32 separates a declined suggestion and a failed AI choice from a promised delivery", async () => {
	await withMondays(async ({ group, store, sql, messages, run, deliver }) => {
		const tick = Date.parse("2031-06-03T08:00:00+09:00");
		const due = tick + 12 * 3600000;
		await briefingSettings(db, group).save({ ...defaults, evening: true });
		const repo = createReminderRepository(db);
		await repo.create(group, "pass", "見学証を出す", { kind: "once", at: due });
		const event = {
			title: "見学",
			occurrence: "tour",
			start: "2031-06-04 10:00",
			endExclusive: "2031-06-04 11:00",
			allDay: false,
		};
		const calendar = vi
			.spyOn(await import("../../src/bootstrap/shared-calendar"), "sharedCalendar")
			.mockReturnValue({ list: async () => ({ events: [event], truncated: false }) });
		try {
			run.mockImplementation(async () => modelText('{"index":0,"hint":"prepare"}'));
			await deliver(tick);
			expect(messages[0]).toContain("見学");
			const log = new FamilyDeliveries(sql);
			expect(log.react("2031-06-03/morning", "dismiss", tick + 60000)).toBe(true);
			expect(log.allowed({ occurrence: "tour", newAction: true }, due)).toBe(false);
			expect(await repo.active(group)).toMatchObject([{ title: "見学証を出す", next_at: due }]);
			run.mockReset().mockRejectedValue(new Error("AI unavailable"));
			calendar.mockReturnValue({
				list: async () => ({
					events: [
						{
							...event,
							title: "別件",
							occurrence: "other",
							start: "2031-06-03 21:00",
							endExclusive: "2031-06-03 22:00",
						},
					],
					truncated: false,
				}),
			});
			await deliver(due);
			expect(run).toHaveBeenCalled();
			await replayDue(group, store, sql, due);
			run.mockImplementation(async () => modelText('{"index":0,"hint":"pack"}'));
			calendar.mockReturnValue({ list: async () => ({ events: [event], truncated: false }) });
			await deliver(due + 3600000);
			expect(messages).toHaveLength(3);
			expect(messages[1]).toContain("🔔 見学証を出す");
			expect(messages[2]).toContain("見学");
			expect(messages[2]).not.toMatch(/持ち物|集合場所|見学証/);
			expect(await repo.active(group)).toHaveLength(0);
		} finally {
			calendar.mockRestore();
		}
	});
});
it("reuses only this family's current published forecast and its actual rain window", async () => {
	await db.exec(checksMigration.replaceAll("\n", " "));
	const { forecastSource } = await import("../../src/bootstrap/weather");
	const group = crypto.randomUUID();
	const now = Date.parse("2031-06-03T11:00:00+09:00");
	const store = publicChecks(db, group, "weather");
	const value = {
		issued: now,
		rain: [{ at: now + 3 * 3600000, end: now + 5 * 3600000, chance: 90 }],
		temperatures: [],
	};
	await refresh(
		store,
		{ scope: "tokyo", window: String(now), until: now + 600000 },
		async () => ({ expires: now + 13 * 3600000, value }),
		async () => true,
		() => now,
	);
	const clock = vi.spyOn(Date, "now").mockReturnValue(now + 60000);
	const fetcher = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
	try {
		const allowed = async () => true;
		await expect(forecastSource("saitama", db, group, async () => false)).rejects.toThrow(
			"Weather request changed",
		);
		const rows = await forecastSource("tokyo", db, group, allowed);
		expect(rows[0]?.content).toMatch(/14:00.*16:00.*90%/);
		expect(fetcher).not.toHaveBeenCalled();
		await expect(forecastSource("saitama", db, group, allowed)).rejects.toThrow();
		await expect(forecastSource("tokyo", db, "another-family", allowed)).rejects.toThrow();
		clock.mockReturnValue(now + 7 * 3600000);
		await expect(forecastSource("tokyo", db, group, allowed)).rejects.toThrow();
		expect(fetcher).toHaveBeenCalledTimes(3);
	} finally {
		clock.mockRestore();
		fetcher.mockRestore();
	}
});
