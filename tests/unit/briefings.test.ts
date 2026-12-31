import { expect, it, vi } from "vitest";
import { deliverBriefings } from "../../src/application/proactive/deliver";
import { formatJst } from "../../src/core/jst";
import { defaults, quiet, slots } from "../../src/domain/proactive/schedule";
const morning = Date.parse("2030-03-01T08:00:00+09:00");
it("uses JST and a bounded catch-up window with stable day keys", () => {
	const p = { ...defaults, morningAt: "07:58" };
	expect(slots(p, morning)[0]?.key).toBe("2030-03-01/morning");
	expect(slots(defaults, morning + 5 * 60000)).toEqual(slots(p, morning));
	expect(slots(p, morning + 10 * 60000)).toEqual([]);
	expect(quiet(p, morning - 1)).toBe(true);
	expect(quiet(p, morning)).toBe(false);
	expect(quiet({ ...p, quietFrom: "10:00", quietTo: "12:00" }, morning + 3 * 3600000)).toBe(true);
	expect(slots({ ...defaults, level: "quiet" }, morning + 3600000)).toEqual([]);
});
it("rejects stale configuration, invalidated sources and late deliveries before reserving", async () => {
	const send = vi.fn();
	const settings = { load: vi.fn().mockResolvedValue(defaults), save: vi.fn() };
	const log = { available: () => true, reserve: vi.fn(() => true), sent: vi.fn(), skip: vi.fn() };
	const run = (valid = true, now = morning) =>
		deliverBriefings(
			morning,
			settings,
			log,
			(fn) => fn(),
			async () => ({ current: async () => valid, send }),
			() => now,
		);
	settings.load.mockResolvedValueOnce(defaults).mockResolvedValueOnce({ ...defaults, version: 1 });
	await run();
	await run(false);
	await run(true, morning + 600000);
	expect(log.reserve).not.toHaveBeenCalled();
	await run();
	expect(send).toHaveBeenCalledWith("2030-03-01/morning", false);
	expect(log.sent).toHaveBeenCalledOnce();
});
it("never extends the deadline by retrying a later tick", async () => {
	const prepare = vi.fn(async () => ({ current: async () => true, send: vi.fn() }));
	const log = { available: () => true, reserve: vi.fn(() => true), sent: vi.fn(), skip: vi.fn() };
	await deliverBriefings(
		morning + 300000,
		{ load: async () => defaults, save: vi.fn() },
		log,
		(fn) => fn(),
		prepare,
		() => morning + 600000,
	);
	expect(log.reserve).not.toHaveBeenCalled();
});
import { agendaDay, renderAgenda } from "../../src/application/proactive/agenda";
it("projects recurring alerts into tomorrow and labels calendar gaps", () => {
	const day = agendaDay({ kind: "evening", day: "2030-03-01", key: "x" });
	const text = renderAgenda(
		{
			day,
			calendar: {
				events: [
					{
						title: "架空の会",
						start: "2030-03-02 10:30",
						endExclusive: "2030-03-02 11:00",
						allDay: false,
					},
				],
				truncated: true,
			},
			notifications: [
				{
					id: "r",
					title: "支度",
					next_at: morning,
					anchor_at: morning,
					event_at: morning + 3600000,
					kind: "daily",
					group_id: "x",
					status: "active",
					version: 1,
					last_event: "e",
				},
			],
			now: morning + 13 * 3600000,
			tasks: [
				{
					title: "返却",
					id: "x",
					members: [{ name: "家族", speaker: "a" }],
					nextAt: morning,
					occurrences: [],
					notifiedDay: null,
					status: "active",
					schedule: { kind: "once", at: morning },
				},
			],
		},
		true,
	);
	expect(text).toContain("明日（03/02）");
	expect(text).toMatch(/08:00　通知　支度（開始 09:00）\n10:30　架空の会\n未完了　タスク　返却/);
	expect(text).toContain("一部");
});

it("does not count a late evening task as overdue and previews the next day", () => {
	const at = morning + 15 * 3600000;
	const text = renderAgenda(
		{
			day: "2030-03-02",
			calendar: null,
			notifications: [],
			now: morning + 13 * 3600000,
			tasks: [
				{
					id: "x",
					title: "植木",
					members: [{ name: "家族", speaker: "a" }],
					nextAt: at,
					occurrences: [],
					notifiedDay: null,
					status: "active",
					schedule: { kind: "daily", at },
				},
			],
		},
		true,
	);
	expect(text).toContain("23:00　タスク　植木");
	expect(text).not.toContain("未完了");
});
import { candidates, chooseSuggestion } from "../../src/application/proactive/suggest";
const topic = {
	source: "user-key",
	thread: "internal-thread",
	at: morning - 86400000,
	version: 1,
	owner: "owner-id",
	action: "宿を予約する",
	revisitAt: null,
};
const event = {
	title: "架空の会",
	start: "2030-03-01 12:00",
	endExclusive: "2030-03-01 13:00",
	allDay: false,
};
const extra = { day: "2030-03-01", kind: "extra" as const, key: "slot" };
it("gates preparation, urgency, masked entries and untimed topics by initiative", () => {
	const active = { ...defaults, level: "active" as const };
	const events = [event, { ...event, title: "A・予定あり" }, { ...event, title: "非公開" }];
	expect(candidates(defaults, extra, morning, [topic], events)).toEqual([]);
	expect(candidates(active, extra, morning, [topic], events)).toHaveLength(2);
	expect(
		candidates({ ...active, preparation: false }, extra, morning, [topic], events),
	).toMatchObject([{ kind: "topic" }]);
	expect(
		candidates({ ...active, conversations: false }, extra, morning, [topic], events),
	).toMatchObject([{ kind: "calendar" }]);
	expect(
		candidates(defaults, extra, morning, [{ ...topic, revisitAt: morning }], events),
	).toHaveLength(1);
});
it("selects only a known option, passes no internal IDs, and stays silent on invalid model output", async () => {
	const items = candidates({ ...defaults, level: "active" }, extra, morning, [topic], [event]);
	const generate = vi
		.fn()
		.mockResolvedValueOnce('{"index":1,"hint":"route"}')
		.mockResolvedValueOnce('{"index":1,"hint":"delete"}')
		.mockResolvedValueOnce('{"index":9,"hint":"route"}')
		.mockRejectedValueOnce(Error("timeout"))
		.mockResolvedValueOnce("invalid")
		.mockResolvedValueOnce('{"index":null}');
	const choose = () => chooseSuggestion(items, defaults, morning, { generate });
	expect((await choose()).choice?.message).toContain("出発時刻");
	expect(JSON.stringify(generate.mock.calls)).not.toMatch(/owner-id|user-key|internal-thread/);
	for (let i = 0; i < 4; i++) expect(await choose()).toEqual({ decision: "failed" });
	expect(await choose()).toEqual({ decision: "declined" });
});
it("drops a stale proposal without suppressing its regular agenda", async () => {
	const send = vi.fn();
	const log = { available: () => true, reserve: vi.fn(() => true), sent: vi.fn(), skip: vi.fn() };
	for (const tick of [morning, morning + 3600000]) {
		await deliverBriefings(
			tick,
			{ load: async () => defaults, save: vi.fn() },
			log,
			(fn) => fn(),
			async () => ({
				current: async () => true,
				decision: "selected",
				candidate: () => undefined,
				send,
			}),
			() => tick,
		);
	}
	expect(send).toHaveBeenCalledExactlyOnceWith("2030-03-01/morning", false);
	expect(log.skip).toHaveBeenCalledOnce();
	expect(log.skip.mock.calls[0]?.[2]).toBe("stale");
	expect(log.reserve.mock.calls[0]).toContain("stale");
});

import { monthlyAssetNote } from "../../src/bootstrap/asset-briefing";
it("adds only a Web link to opted-in first morning briefings outside quiet hours", () => {
	const env = {
		WEB_ACCESS_AUD: "web",
		WEB_ACCESS_TEAM: "team",
		WEB_ACCESS_EMAILS: "example@example.test",
		MCP_RESOURCE: "https://family.example.test/mcp",
	};
	const tick = Date.parse("2030-02-01T08:00:00+09:00");
	const slot = { day: "2030-02-01", kind: "morning", key: "test" } as const;
	const p = { ...defaults, assetReminder: true };
	expect(monthlyAssetNote(env, slot, defaults, tick)).toBe("");
	expect(monthlyAssetNote(env, slot, p, tick)).toBe(
		"\n\n資産画面で積み立てや先月の支出を振り返りませんか？\nhttps://family.example.test/app/?view=assets",
	);
	expect(monthlyAssetNote(env, { ...slot, day: "2030-02-02" }, p, tick)).toBe("");
	expect(monthlyAssetNote(env, { ...slot, kind: "evening" }, p, tick)).toBe("");
	expect(monthlyAssetNote(env, slot, { ...p, quietTo: "09:00" }, tick)).toBe("");
	expect(monthlyAssetNote({}, slot, p, tick)).toBe("");
	expect(monthlyAssetNote(env, slot, p, tick, "先月の純資産")).toBe(
		"\n\n先月の純資産\nhttps://family.example.test/app/?view=assets",
	);
});

it("limits budget prompts to enabled, eligible topics and calendar events", async () => {
	const items = candidates(
		{ ...defaults, level: "active" },
		extra,
		morning,
		[topic],
		[{ ...event, title: "家族旅行" }],
	);
	const generate = vi.fn().mockResolvedValue('{"index":0,"hint":"budget"}');
	expect((await chooseSuggestion(items, defaults, morning, { generate })).choice).toBeUndefined();
	for (const item of items) {
		const { choice } = await chooseSuggestion([item], defaults, morning, { generate }, true);
		expect(choice?.budget).toBe(true);
		expect(choice?.message).toContain(item.text);
		expect(choice?.message).toContain("費用");
	}
});

import {
	investigation,
	investigationRequest,
} from "../../src/application/improvements/investigation";

it("keeps symptoms independent and only accepts discussion of a known repeated symptom", async () => {
	const stats = {
		requests: 2,
		missed: 2,
		silent: 1,
		plain: 1,
		pending: 2,
		uncertain: 2,
		confirmations: 0,
		helpful: 0,
		later: 0,
		dismiss: 0,
		quoted: 0,
		registered: 0,
	};
	expect(investigation(null, () => true)).toBeUndefined();
	expect(investigation(stats, () => true)).toBeUndefined();
	const repeated = { ...stats, silent: 2, plain: 3 };
	const item = investigation(repeated, () => true);
	if (!item) throw Error("missing investigation");
	expect(item.key).toBe("improvement:plain");
	expect(investigation(repeated, (key) => key !== item.key)?.key).toBe("improvement:silent");
	expect(investigationRequest(true, () => item.key)).toContain("説明だけ");
	expect(investigationRequest(true, () => "unrelated")).toBeUndefined();
	expect(investigationRequest(false, () => item.key)).toBeUndefined();
	const generate = vi
		.fn()
		.mockResolvedValueOnce('{"index":0,"hint":"budget"}')
		.mockResolvedValueOnce('{"index":null}');
	const choose = () => chooseSuggestion([item], defaults, morning, { generate }, true);
	expect((await choose()).decision).toBe("failed");
	expect((await choose()).decision).toBe("declined");
	expect(JSON.stringify(generate.mock.calls)).not.toContain("説明だけ");
	generate.mockResolvedValueOnce('{"index":0,"hint":"discuss"}');
	expect((await choose()).choice?.message).toContain("説明だけ");
});

import { coveredByTask, linkPreparations } from "../../src/application/proactive/preparations";
import { topicKey } from "../../src/application/proactive/suggest";
it("pairs a unique dated action with a shared occurrence and prior work without disclosing ids", async () => {
	const action = "2030-03-02「架空列車」の発券";
	const t = {
		source: "u",
		thread: "trip",
		at: morning - 7200000,
		action,
		version: 1,
		revisitAt: null,
		owner: null,
	};
	const event = {
		title: "家族・架空列車",
		occurrence: "private-ref",
		start: "2030-03-02 10:00",
		endExclusive: "2030-03-02 12:00",
		allDay: false,
	};
	const slot = { key: "a", day: "2030-03-01", kind: "morning" } as const;
	const proof = {
		observe: vi.fn(() => ({ changed: true, sequence: 1 })),
		recent: () => [{ id: "job-ref", goal: action }],
		fingerprint: async () => "moment",
	};
	const link = (events: (typeof event)[], p = defaults) =>
		linkPreparations([t], events, p, slot, morning, proof);
	for (const events of [
		[event, event],
		[{ ...event, title: "家族・別の列車" }],
		[{ ...event, start: "2030-03-01 12:00" }],
		[{ ...event, title: "家族・非公開" }],
	])
		expect((await link(events)).topics).toEqual([t]);
	expect((await link([event, event])).matched).toBe(false);
	expect((await link([{ ...event, title: "家族・非公開" }])).matched).toBeUndefined();
	expect((await link([event], { ...defaults, conversations: false })).matched).toBeUndefined();
	expect(proof.observe).not.toHaveBeenCalled();
	const linked = await link([event]);
	expect(linked.events).toEqual([]);
	expect(linked.matched).toBe(true);
	const item = linked.topics[0];
	if (!item) throw Error();
	expect(topicKey(item)).toContain("change:");
	const prior = { ...t, occurrenceRef: event.occurrence };
	const moved = { ...event, start: "2030-03-01 12:00", title: "家族・変更後の遠足" };
	const replacement = { ...event, occurrence: "other" };
	const updated = await linkPreparations(
		[prior],
		[moved, replacement],
		defaults,
		slot,
		morning,
		proof,
	);
	expect(updated.topics[0]?.preparation?.start).toBe(moved.start);
	expect(updated.events).toEqual([replacement]);
	const job = await linkPreparations([t], [event], defaults, slot, morning, {
		...proof,
		recent: () => [
			{ id: "match", goal: "きっぷの予約", source: "u", version: 2 },
			{ id: "other", goal: action, source: "other" },
		],
	});
	expect(job.topics[0]?.preparation).toMatchObject({ work: "match", workVersion: 2 });
	expect(candidates(defaults, slot, morning, updated.topics, [])[0]?.text).toBe(moved.title);
	for (const list of [[], [replacement], [{ ...event, title: "家族・非公開" }]]) {
		expect((await linkPreparations([prior], list, defaults, slot, morning, proof)).topics).toEqual(
			[],
		);
	}
	expect(
		(
			await linkPreparations(
				[prior],
				[event],
				{ ...defaults, preparation: false },
				slot,
				morning,
				proof,
			)
		).topics,
	).toEqual([]);

	proof.observe.mockReturnValue({ changed: false, sequence: 1 });
	const normal = await link([event]);
	expect(normal.topics.map(topicKey)).toEqual([topicKey(item)]);
	expect(
		candidates(
			defaults,
			{ ...slot, kind: "extra" },
			morning + 25 * 3600000,
			normal.topics,
			normal.events,
		),
	).toHaveLength(1);
	const generate = vi.fn().mockResolvedValue('{"index":0,"hint":"discuss"}');
	const result = await chooseSuggestion(
		candidates(defaults, slot, morning, linked.topics, linked.events),
		defaults,
		morning,
		{ generate },
	);
	expect(result.choice?.message).toContain("前のおしごと");
	expect(JSON.stringify(generate.mock.calls)).not.toMatch(/private-ref|job-ref/);
	expect(
		renderAgenda(
			{
				day: slot.day,
				calendar: { events: [event], truncated: false },
				tasks: [],
				notifications: [],
				now: morning,
			},
			false,
		),
	).not.toContain("架空列車");
});

import { revisionFor, sameRevision } from "../../src/application/proactive/revisions";
it("only proposes an unambiguous shared revision in the originating thread and rechecks the parent", () => {
	const t = {
		source: "u",
		thread: "trip",
		at: morning - 7200000,
		action: "見直しておきたい旅行の準備",
		revisionTitle: "旅行の準備",
		version: 1,
		revisitAt: null,
		owner: null,
	};
	const row = {
		title: "旅行の準備",
		space: "旅行",
		update: { key: "abc12345", parent: "parent", version: 1, space: "id" },
	};
	const docs = { revisionTargets: vi.fn().mockReturnValue([row.update]) };
	expect(revisionFor(t, docs)).toEqual(row.update);
	expect(docs.revisionTargets).toHaveBeenCalledWith("trip", "旅行の準備");
	docs.revisionTargets.mockReturnValue([]);
	expect(
		revisionFor({ ...t, revisionTitle: "旅行", action: "資料「旅行」を更新" }, docs),
	).toBeUndefined();
	expect(
		revisionFor({ ...t, revisionTitle: null, action: "資料「旅行の準備」を読む" }, docs),
	).toBeUndefined();
	docs.revisionTargets.mockReturnValue([row.update, row.update]);
	expect(revisionFor(t, docs)).toBeUndefined();
	expect(sameRevision(row.update, { ...row.update, parent: "other" })).toBe(false);
});

it("reviews repeated outcomes only and keeps investigation distinct from approval", () => {
	const stats = {
		completed: 20,
		verified: 12,
		replanned: 5,
		incomplete: 9,
		insufficient: 4,
		exhausted: 2,
		malformed: 1,
		disallowed: 0,
		failed: 1,
		dismissed: 2,
	};
	expect(investigation(null, () => true, stats)).toBeUndefined();
	for (const field of ["malformed", "disallowed", "failed", "dismissed"] as const) {
		const repeated = { ...stats, [field]: stats[field] + 1 };
		const item = investigation(null, () => true, repeated);
		expect(item?.key).toMatch(/^improvement:/);
		expect(investigation(null, () => false, repeated)).toBeUndefined();
		expect(investigationRequest(true, () => item?.key)).toContain("架空の例と反例");
		expect(investigationRequest(false, () => item?.key)).toBeUndefined();
	}
});
it("opens a category-specific investigation only for repeated gaps, without passing private data", () => {
	const row = { area: "search" as const, label: "private", silent: 1, unused: 1, handled: 20 };
	expect(investigation(null, () => true, null, [{ ...row, unused: 0 }])).toBeUndefined();
	const proposal = investigation(null, () => true, null, [row]);
	expect(proposal?.key).toBe("improvement:area:search");
	expect(proposal?.text).toContain("Web検索");
	expect(investigation(null, () => false, null, [row])).toBeUndefined();
	const spec = investigationRequest(true, () => proposal?.key);
	expect(spec).toContain("Web検索");
	expect(spec).not.toContain("private");
	expect(investigationRequest(true, () => "improvement:area:private")).toBeUndefined();
});

it("leaves matching preparations with the assigned task, without changing other periods", () => {
	const title = "「架空列車」の発券";
	const topic = {
		action: `2030-03-01${title}`,
		source: "u",
		owner: "A",
		thread: "t",
		at: morning,
		version: 1,
		revisitAt: null,
	};
	const task = {
		id: "id",
		title,
		members: [{ name: "A", speaker: "A" }],
		schedule: { at: morning, kind: "daily" as const },
		nextAt: morning,
		status: "active" as const,
		occurrences: [],
		notifiedDay: null,
	};
	expect(coveredByTask(topic, [task], morning)).toBe(true);
	expect(task.occurrences).toEqual([]);
	expect(coveredByTask({ ...topic, owner: null }, [task], morning)).toBe(false);
	expect(
		coveredByTask(
			{ ...topic, owner: null, sourceEvent: "event", action: "きっぷを受け取る" },
			[{ ...task, id: "task:event", schedule: { at: morning, kind: "once" } }],
			morning,
		),
	).toBe(true);
	expect(
		coveredByTask(
			{ ...topic, sourceEvent: "event", action: "きっぷを受け取る" },
			[{ ...task, id: "task:event" }],
			morning,
		),
	).toBe(false);
	expect(
		coveredByTask(
			{
				...topic,
				preparation: {
					moment: "m",
					occurrence: "o",
					changed: true,
					currentTitle: "変更",
					sequence: 1,
					start: "2030-03-01 12:00",
				},
			},
			[task],
			morning,
		),
	).toBe(false);
	expect(coveredByTask({ ...topic, owner: "B" }, [task], morning)).toBe(false);
	expect(coveredByTask(topic, [task, task], morning)).toBe(false);
	expect(coveredByTask(topic, [{ ...task, nextAt: morning + 86400000 }], morning)).toBe(false);
	expect(
		coveredByTask(
			topic,
			[
				{
					...task,
					nextAt: null,
					occurrences: [{ id: "A1", speaker: "A", dueAt: morning, doneAt: morning }],
				},
			],
			morning,
		),
	).toBe(true);
});

import { shortlist, withRain } from "../../src/application/proactive/priority";
it("uses one slot for a timely preparation or the forecast without a competing generic prompt", () => {
	const event = {
		kind: "calendar" as const,
		text: "集合",
		key: "event",
		start: "2030-03-01 09:30",
	};
	const later = { ...event, start: "2030-03-01 12:00" };
	const general = {
		kind: "improvement" as const,
		key: "proposal",
		text: "改善",
		symptom: "未確認",
	};
	const reminder = (at: number) => ({
		kind: "topic" as const,
		key: "r",
		text: "通知",
		topic: {
			thread: "t",
			action: "通知",
			source: "m",
			version: 1,
			at: morning,
			owner: null,
			revisitAt: null,
			reminderAt: at,
		},
	});
	const soon = reminder(morning + 7200000);
	expect(
		shortlist([reminder(morning), soon, reminder(morning + 183 * 86400000)], morning, true),
	).toEqual([soon]);
	expect(shortlist([event, general], morning, false)).toEqual([event]);
	expect(shortlist([later, general], morning, true)).toEqual([]);
	expect(shortlist([later, general, event], morning, true)).toEqual([event]);
	expect(shortlist([later, general], morning, false)).toEqual([later, general]);
	const rainAt = morning + 4 * 3600000;
	const rain = {
		kind: "weather" as const,
		rainAt,
		key: "rain",
		issued: morning,
		until: rainAt + 3600000,
		message: "12〜18時の降水確率は80%。外出なら傘を。",
	};
	const visit = {
		kind: "calendar" as const,
		key: "event",
		start: formatJst(rainAt),
		occurrence: "visit",
		text: "展示会",
		message: "確認しますか？",
	};
	expect(shortlist([visit], morning, true, rainAt)).toEqual([visit]);
	const combined = withRain(visit, rain);
	expect(combined).toMatchObject({ weather: rain, occurrence: "visit", key: "event" });
	expect(combined.message).toContain("80%");
	expect(combined.message).not.toContain("確認しますか");
	for (const offset of [-60000, 6 * 3600000]) {
		const outside = { ...visit, start: formatJst(rainAt + offset) };
		expect(withRain(outside, rain)).toBe(outside);
	}
	const weatherOnly = {
		...defaults,
		weather: "tokyo" as const,
		conversations: false,
		preparation: false,
	};
	expect(slots(weatherOnly, morning + 25 * 3600000)).toEqual([]);
	expect(slots(weatherOnly, morning + 86400000)).toHaveLength(1);
});

it("provides bounded topic preferences only to the known owner and never adds an action", async () => {
	const item = { kind: "topic" as const, topic, text: "外出の候補を相談", key: "key" };
	const fact = {
		id: "hidden",
		subject: "owner-id",
		key: "好み:外出",
		text: "外出は屋内を優先",
		sourceIds: ["secret"],
		updatedAt: morning,
		expiresAt: null,
	};
	const generate = vi.fn().mockResolvedValue('{"index":null}');
	const run = async (owner: string | null, text: string) => {
		generate.mockClear();
		const choice = await chooseSuggestion(
			[{ ...item, topic: { ...topic, owner }, text }],
			defaults,
			morning,
			{ generate },
			false,
			[
				fact,
				{ ...fact, text: "外出は屋外を優先", expiresAt: morning },
				{ ...fact, text: "秘密の金額を送る" },
			],
		);
		expect(choice.decision).toBe("declined");
		expect(generate).toHaveBeenCalledOnce();
		return JSON.stringify(generate.mock.calls);
	};
	const first = await run(topic.owner, item.text);
	expect(first).toContain(fact.text);
	expect(first).not.toMatch(/owner-id|hidden|secret|秘密の金額|外出は屋外を優先/);
	expect(await run(null, item.text)).not.toContain(fact.text);
	expect(await run("other", item.text)).not.toContain(fact.text);
	expect(await run(topic.owner, "食事の相談")).not.toContain(fact.text);
});

it("uses corrections only as fixed test guidance for a known approved investigation", () => {
	const key = () => "improvement:analysis";
	const base = investigationRequest(true, key);
	expect(investigationRequest(true, key, () => "initiative")).toContain("新たな許可");
	expect(investigationRequest(true, key, () => "context")).toContain("別の対象");
	expect(investigationRequest(true, key, () => "foreign")).toBe(base);
	expect(investigationRequest(false, key, () => "initiative")).toBeUndefined();
	expect(
		investigationRequest(
			true,
			() => "foreign",
			() => "initiative",
		),
	).toBeUndefined();
});

it("SK29 respects precise forecast intervals without changing normal near-event filtering", async () => {
	const { weatherAdvice } = await import("../../src/domain/proactive/weather");
	const { rainWindow } = await import("../../src/application/proactive/priority");
	const { slots } = await import("../../src/domain/proactive/schedule");
	const at = (hour: number) => Date.parse("2031-06-03T00:00:00+09:00") + hour * 3600000;
	const settings = { ...defaults, weather: "tokyo" as const };
	const slot = slots(settings, at(11))[0];
	if (!slot) throw Error("no slot");
	const storm = weatherAdvice(settings, slot, at(11), {
		issued: at(11),
		temperatures: [],
		rain: [{ at: at(14), end: at(16), chance: 95 }],
	});
	if (!storm) throw Error("missing forecast");
	expect(storm.message).toContain("14〜16時");
	const events = [14, 15, 16].map((h) => ({
		title: "予定",
		occurrence: String(h),
		start: `2031-06-03 ${h}:00`,
		endExclusive: `2031-06-03 ${h}:30`,
		allDay: false,
	}));
	expect(candidates(settings, slot, at(11), [], events)).toEqual([]);
	const expanded = candidates(
		settings,
		slot,
		at(11),
		[],
		events,
		new Set(),
		rainWindow(storm.rainAt, storm.rainUntil),
	);
	expect(expanded.map((c) => c.kind === "calendar" && c.occurrence)).toEqual(["14", "15"]);
});
import { checklistChange } from "../../src/application/proactive/revisions";
it("SK31 only compares two complete, unambiguous checklists and keeps packed items distinct from removed ones", () => {
	const before = "# 旅行\n- [ ] 地図\n- [x] 帽子";
	const after = "# 旅行\n- [x] 帽子\n- [ ] 上着\n- [x] 財布";
	expect(checklistChange(before, after)).toBe(
		"地図は準備リストから外れました。上着が追加されました。",
	);
	for (const content of [
		before,
		before.replace("[ ]", "[x]"),
		after.replace("旅行", "別件"),
		`${after}\n補足`,
		`${after}\n- [ ] 帽子`,
		`${after}\n- [ ] パスワード`,
		"",
	])
		expect(checklistChange(before, content)).toBeUndefined();
});
