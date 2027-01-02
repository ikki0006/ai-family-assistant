import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import migration from "../../migrations/0002_garbage_reminders.sql?raw";
import profileMigration from "../../migrations/0007_family_profiles.sql?raw";
import listMigration from "../../migrations/0008_family_lists.sql?raw";
import { agendaDay, renderAgenda } from "../../src/application/proactive/agenda";
import { pendingCollections } from "../../src/application/reminder/garbage-reminder";
import { collectionStore } from "../../src/bootstrap/collection-check";
import { defaults, slots } from "../../src/domain/proactive/schedule";
import { createLinePushSender } from "../../src/infrastructure/line/push-sender";
import { createReminderLedger } from "../../src/infrastructure/persistence/d1/garbage-schedule";

const db = (env as unknown as { DB: D1Database }).DB;
const time = Date.parse("2026-10-05T14:00:00Z");
const bindings = {
	DB: db,
	LINE_ALLOWED_GROUP_ID: `C${"1".repeat(32)}`,
	LINE_CHANNEL_ACCESS_TOKEN: "test-only-token",
};
// Fictional data only.
const config = {
	validFrom: "2026-01-01",
	validThrough: "2026-12-31",
	rules: [{ label: "架空品目", weekday: 2 }],
	overrides: {},
};

import familySettings from "../../migrations/0015_family_briefings.sql?raw";
import checksMigration from "../../migrations/0029_public_checks.sql?raw";
import activityMigration from "../../migrations/0030_public_check_activity.sql?raw";
beforeAll(async () => {
	await db.exec(checksMigration.replaceAll("\n", " "));
	await db.exec(activityMigration.replaceAll("\n", " "));
	await db.exec(familySettings.replaceAll("\n", " "));
	await (env as unknown as { DB: D1Database }).DB.exec(profileMigration.replace(/\n/g, " "));
	await (env as unknown as { DB: D1Database }).DB.exec(listMigration.replace(/\n/g, " "));
	await db.exec(migration.replace(/--[^\n]*/g, "").replace(/\n/g, " "));
});
beforeEach(async () => {
	await db.exec("DELETE FROM reminder_deliveries; DELETE FROM garbage_schedule;");
	await db
		.prepare("INSERT INTO garbage_schedule (id, config_json) VALUES (1, ?)")
		.bind(JSON.stringify(config))
		.run();
});

it("reads D1, sends one Push, and suppresses subsequent cron retries", async () => {
	const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({}));
	await exerciseTransport(time, bindings, fetcher);
	await exerciseTransport(time + 5 * 60_000, bindings, fetcher);
	expect(fetcher).toHaveBeenCalledOnce();
	expect(fetcher.mock.calls[0]?.[0]).toBe("https://api.line.me/v2/bot/message/push");
	const payload = JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body));
	expect(payload.to).toBe(bindings.LINE_ALLOWED_GROUP_ID);
	expect(payload.messages[0].text).toContain("架空品目");
	const rows = await db.prepare("SELECT * FROM reminder_deliveries").all();
	expect(rows.results).toHaveLength(1);
	expect(JSON.stringify(rows.results)).not.toContain(bindings.LINE_ALLOWED_GROUP_ID);
});

it("retries an ambiguous send with the same LINE retry key", async () => {
	const fetcher = vi
		.fn<typeof fetch>()
		.mockRejectedValueOnce(new Error("network lost"))
		.mockResolvedValueOnce(
			new Response("{}", { status: 409, headers: { "x-line-accepted-request-id": "accepted" } }),
		);
	await expect(exerciseTransport(time, bindings, fetcher)).rejects.toThrow(
		"LINE push transport failed",
	);
	await exerciseTransport(time + 5 * 60_000, bindings, fetcher);
	expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).get("x-line-retry-key")).toBe(
		new Headers(fetcher.mock.calls[1]?.[1]?.headers).get("x-line-retry-key"),
	);
	expect((await db.prepare("SELECT * FROM reminder_deliveries").all()).results).toHaveLength(1);
});

it("fails closed for missing destination or corrupt schedule, without external calls", async () => {
	const fetcher = vi.fn<typeof fetch>();
	await expect(
		exerciseTransport(time, { ...bindings, LINE_ALLOWED_GROUP_ID: "" }, fetcher),
	).rejects.toThrow();
	await db.prepare("UPDATE garbage_schedule SET config_json = '{}' WHERE id = 1").run();
	await expect(exerciseTransport(time, bindings, fetcher)).rejects.toThrow();
	expect(fetcher).not.toHaveBeenCalled();
});

it("records the correct collection date after a year boundary and deduplicates an evening retry", async () => {
	const at = Date.parse("2026-12-31T23:00:00+09:00");
	await db
		.prepare("UPDATE garbage_schedule SET config_json=? WHERE id=1")
		.bind(
			JSON.stringify({
				...config,
				overrides: { "2026-12-31": [], "2027-01-01": ["臨時"] },
				validThrough: "2027-03-31",
			}),
		)
		.run();
	const recordSent = vi.fn();
	const namespace = {
		idFromName: () => bindings.LINE_ALLOWED_GROUP_ID,
		get: () => ({ recordSent }),
	};
	const runtime = { ...bindings, CONVERSATIONS: namespace } as unknown as Parameters<
		typeof exerciseTransport
	>[1];
	const fetcher = vi
		.fn<typeof fetch>()
		.mockImplementation(async () => Response.json({ sentMessages: [{ id: "m1" }] }));
	await exerciseTransport(at, runtime, fetcher);
	await exerciseTransport(at + 5 * 60000, runtime, fetcher);
	expect(recordSent).toHaveBeenCalledExactlyOnceWith(
		"m1",
		expect.stringContaining("1/1"),
		"2027-01-01",
	);
});

// Exercise retry keys on the transport independently of the DO's no-replay policy.
async function exerciseTransport(
	tick: number,
	runtime: typeof bindings & {
		CONVERSATIONS?: {
			get: (id: string) => { recordSent: (id: string, text: string, date: string) => void };
		};
	},
	fetcher: typeof fetch,
) {
	const group = runtime.LINE_ALLOWED_GROUP_ID;
	if (!group) throw Error("Missing group");
	const slot = slots({ ...defaults, evening: true, eveningAt: "23:00" }, tick)[0];
	if (!slot) return;
	const day = agendaDay(slot);
	const evening = slot.kind === "evening";
	const ledger = createReminderLedger(db);
	const collections = await pendingCollections(
		collectionStore(db, group),
		ledger,
		group,
		day,
		evening,
	);
	if (!collections.length) return;
	const sender = createLinePushSender(
		runtime.LINE_CHANNEL_ACCESS_TOKEN,
		fetcher,
		undefined,
		async (id, text) => runtime.CONVERSATIONS?.get(group).recordSent(id, text, day),
	);
	await sender.push(
		group,
		renderAgenda(
			{ day, notifications: [], tasks: [], calendar: null, now: tick, collections },
			evening,
		),
		slot.key,
	);
	for (const note of collections) await ledger.markSent(note.key, tick);
}

import { changeSettings } from "../../src/application/proactive/preferences";
import { briefingSettings } from "../../src/infrastructure/persistence/d1/briefings";
it("keeps an initial local manual calendar and drops it on a confirmed move", async () => {
	const empty = briefingSettings(db, "empty");
	await changeSettings(empty, 0, { municipality: "" });
	expect((await empty.load()).locationVersion).toBeUndefined();
	expect(await collectionStore(db, "empty").load()).toMatchObject(config);
	const repo = briefingSettings(db, "move");
	const store = collectionStore(db, "move", config.validThrough);
	await changeSettings(repo, 0, {
		municipality: "東京都練馬区",
		district: "架空町１丁目",
		weather: "chiba",
		locationVersion: 42,
	});
	expect(await repo.load()).toMatchObject({
		weather: "chiba",
		district: "架空町1丁目",
		locationVersion: 1,
	});
	expect(await store.load()).toMatchObject(config);
	expect(await collectionStore(db, "move", "2027-01-01").load()).toBeNull();
	await changeSettings(repo, 1, { weatherLinked: true });
	expect(await repo.load()).toMatchObject({ weather: "tokyo", locationVersion: 1 });
	await changeSettings(repo, 2, { municipality: "架空市" });
	expect(await repo.load()).toMatchObject({ district: "", locationVersion: 2 });
	expect((await repo.load()).weather).toBeUndefined();
	expect(await store.load()).toBeNull();
	await changeSettings(repo, 3, { municipality: "" });
	expect(await store.load()).toBeNull();
});

import { collectionArea } from "../../src/bootstrap/collection-area";
import { checkCollection, currentCollectionReply } from "../../src/bootstrap/collection-check";
import { publicChecks } from "../../src/infrastructure/persistence/d1/public-checks";
import { weeklySchedule } from "../../src/infrastructure/public/nerima-weekly";
const head = [
	"町名",
	"丁目",
	"可燃ごみ",
	"不燃ごみ",
	"容器包装プラスチック(注釈)・古紙(新聞、ダンボール等)",
	"びん・缶",
	"ペットボトル",
	"令和8年4月~9年3月",
];
function table(...parts: string[]) {
	const rows = [
		head,
		...parts.map((part) => [
			"架空町",
			part,
			"月曜・木曜",
			"第1・3火曜",
			"水曜",
			"木曜",
			"金曜",
			"PDF",
		]),
	];
	return `<caption>あ行の地域（令和8年度）</caption>${rows.map((r) => `<tr><td>${r.join("</td><td>")}</td></tr>`).join("")}`;
}
it("rejects mismatched years, incomplete headings, building exceptions and overlapping rows", () => {
	const read = (page: string) => weeklySchedule([page], "架空町3丁目", 2026);
	expect(read(table("1・3丁目", "2丁目"))?.rules[2]).toMatchObject({ weeks: [1, 3], weekday: 2 });
	expect(read(table("1~3丁目", "3丁目"))).toBeNull();
	expect(read(table("全域", "3丁目1番"))).toBeNull();
	expect(read(table("全域").replace("びん", "別"))).toBeNull();
	expect(weeklySchedule([table("全域")], "架空町", 2027)).toBeNull();
});
it("checks locally on a move, fences late reads and reuses only this area and year", async () => {
	const group = "district";
	const repo = briefingSettings(db, group);
	const now = Date.parse("2026-09-01T00:00:00Z");
	const spy = vi.spyOn(Date, "now").mockReturnValue(now);
	const fetcher = vi
		.spyOn(globalThis, "fetch")
		.mockImplementation(
			async (input) =>
				new Response(
					String(input).endsWith("/a_gyochiiki.html")
						? table("1~3丁目")
						: table("全域").replace("架空町", "別町"),
					{ headers: { "content-type": "text/html" } },
				),
		);
	try {
		await changeSettings(repo, 0, { municipality: "架空市" });
		const env = { DB: db, LINE_ALLOWED_GROUP_ID: group };
		await checkCollection(env, group, now, "run");
		expect(fetcher).not.toHaveBeenCalled();
		await changeSettings(repo, 1, { municipality: "練馬区", district: "架空町1丁目" });
		const stale = await collectionArea(db, group, "2026-09-01");
		await changeSettings(repo, 2, { district: "架空町2丁目" });
		await stale.update?.(now);
		expect(fetcher).not.toHaveBeenCalled();
		const prior = now - 86400000;
		spy.mockReturnValue(prior);
		fetcher.mockResolvedValueOnce(
			new Response(table("全域").replace("令和8年度", "令和7年度"), {
				headers: { "content-type": "text/html" },
			}),
		);
		await checkCollection(env, group, prior, "run");
		expect((await publicChecks(db, group, "district").load())?.status).toBe("unpublished");
		spy.mockReturnValue(now);
		fetcher.mockClear();
		await checkCollection(env, group, now, "run");
		await checkCollection(env, group, now, "run");
		spy.mockReturnValue(now + 86400000);
		await checkCollection(env, group, now + 86400000, "run");
		spy.mockReturnValue(now);
		expect(fetcher).toHaveBeenCalledTimes(7);
		expect(JSON.stringify(fetcher.mock.calls)).not.toContain("架空");
		expect((await collectionStore(db, group).load())?.rules).toHaveLength(6);
		expect((await currentCollectionReply(env, group, "2026-09-03"))?.text).toContain("可燃ごみ");
		expect(await collectionStore(db, group, "2027-04-01").load()).toBeNull();
		await changeSettings(repo, 3, { district: "架空町3丁目" });
		expect(await collectionStore(db, group).load()).toBeNull();
		let moved = false;
		fetcher.mockImplementation(async () => {
			if (!moved) {
				moved = true;
				await changeSettings(repo, 4, { municipality: "別市" });
			}
			return new Response(table("全域"), { headers: { "content-type": "text/html" } });
		});
		await checkCollection(env, group, now, "run");
		expect((await publicChecks(db, group, "district").load())?.status).toBe("stale");
		expect(await collectionStore(db, group).load()).toBeNull();
	} finally {
		spy.mockRestore();
		fetcher.mockRestore();
	}
});
