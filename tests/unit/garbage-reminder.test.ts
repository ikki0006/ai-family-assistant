import { expect, it, vi } from "vitest";
import type { GarbageSchedule } from "../../src/application/ports/garbage-schedule";
import { agendaDay, renderAgenda } from "../../src/application/proactive/agenda";
import {
	collectionNotice,
	pendingCollections,
} from "../../src/application/reminder/garbage-reminder";
import { defaults, fresh, slots } from "../../src/domain/proactive/schedule";
const settings = { ...defaults, evening: true, eveningAt: "23:00", level: "quiet" as const };
function planGarbageReminder(data: GarbageSchedule, at: number) {
	const slot = slots(settings, at)[0];
	return slot ? collectionNotice(data, agendaDay(slot), slot.kind === "evening") : null;
}
// Replay a configured slot against the transport and ledger ports. Production reserves the whole agenda.
async function exerciseNotes(
	deps: {
		store: Parameters<typeof pendingCollections>[0];
		ledger: Parameters<typeof pendingCollections>[1] & {
			markSent: (key: string, at: number) => Promise<void>;
		};
		sender: { push: (group: string, text: string, key: string) => Promise<void> };
		groupId: string;
	},
	tick: number,
	now: number,
) {
	if (!fresh(tick, now)) return;
	for (const slot of slots(settings, tick)) {
		const notes = await pendingCollections(
			deps.store,
			deps.ledger,
			deps.groupId,
			agendaDay(slot),
			slot.kind === "evening",
		);
		for (const note of notes) {
			await deps.sender.push(deps.groupId, note.text, note.key);
			await deps.ledger.markSent(note.key, tick);
		}
	}
}
import { garbageScheduleSchema } from "../../src/infrastructure/persistence/d1/garbage-schedule";

// Fictional schedule; never replace fixtures with a household's real schedule.
const schedule: GarbageSchedule = {
	validFrom: "2026-01-01",
	validThrough: "2027-03-31",
	rules: [
		{ label: "品目A", weekday: 2 },
		{ label: "品目B", weekday: 6, weeks: [2, 4] },
	],
	overrides: {},
};
const at = (value: string) => Date.parse(value);

it("plans tomorrow at 23 JST and today at 08 JST with different delivery IDs", () => {
	const night = planGarbageReminder(schedule, at("2026-10-05T14:00:00Z"));
	const morning = planGarbageReminder(schedule, at("2026-10-05T23:00:00Z"));
	expect(night?.text).toContain("明日（10/6）");
	expect(morning?.text).toContain("今日（10/6）");
	expect(night?.text).toContain("品目A");
	expect(night?.key).not.toBe(morning?.key);
	expect(planGarbageReminder(schedule, at("2026-10-05T14:05:00Z"))?.key).toBe(night?.key);
});

it("handles month and year rollover in Japan time", () => {
	const value = {
		...schedule,
		overrides: { "2026-11-01": ["特別品目"], "2027-01-01": ["確認済み臨時品目"] },
	};
	expect(planGarbageReminder(value, at("2026-10-31T14:00:00Z"))?.text).toContain("明日（11/1）");
	expect(planGarbageReminder(value, at("2026-12-31T14:00:00Z"))?.text).toContain(
		"確認済み臨時品目",
	);
});

it("uses nth weekday, including skipping a fifth occurrence", () => {
	for (const day of [10, 24])
		expect(
			planGarbageReminder(schedule, at(`2026-10-${String(day - 1).padStart(2, "0")}T23:00:00Z`))
				?.text,
		).toContain("品目B");
	for (const date of ["2026-10-02", "2026-10-16", "2026-10-30"])
		expect(planGarbageReminder(schedule, at(`${date}T23:00:00Z`))).toBeNull();
});

it("date overrides replace normal rules and an empty override cancels collection", () => {
	expect(
		planGarbageReminder(
			{ ...schedule, overrides: { "2026-10-06": ["振替品目"] } },
			at("2026-10-05T14:00:00Z"),
		)?.text,
	).not.toContain("品目A");
	expect(
		planGarbageReminder(
			{ ...schedule, overrides: { "2026-10-06": [] } },
			at("2026-10-05T14:00:00Z"),
		),
	).toBeNull();
});

it("does not guess unconfirmed holiday schedules, out of season schedules, or unrelated times", () => {
	expect(planGarbageReminder(schedule, at("2026-12-30T14:00:00Z"))?.text).toContain("未確認");
	for (const date of ["2027-04-01T14:00:00Z", "2026-10-05T13:00:00Z", "2026-10-05T14:15:00Z"])
		expect(planGarbageReminder(schedule, at(date))).toBeNull();
});

it("records delivery only after success and retries failures with the same key", async () => {
	const time = at("2026-10-05T14:00:00Z");
	let sent = false;
	const markSent = vi.fn(async () => {
		sent = true;
	});
	const push = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined);
	const dependencies = {
		store: { load: async () => schedule },
		ledger: { wasSent: async () => sent, markSent },
		sender: { push },
		groupId: "test-group",
	};
	await expect(exerciseNotes(dependencies, time, time)).rejects.toThrow("offline");
	expect(markSent).not.toHaveBeenCalled();
	await exerciseNotes(dependencies, time + 5 * 60_000, time + 5 * 60_000);
	await exerciseNotes(dependencies, time + 10 * 60_000, time + 10 * 60_000);
	expect(push).toHaveBeenCalledTimes(2);
	expect(push.mock.calls[0]?.[2]).toBe(push.mock.calls[1]?.[2]);
	expect(markSent).toHaveBeenCalledOnce();
});

it("ignores late cron invocations", async () => {
	const load = vi.fn();
	await exerciseNotes(
		{
			store: { load },
			ledger: { wasSent: vi.fn(), markSent: vi.fn() },
			sender: { push: vi.fn() },
			groupId: "test",
		},
		0,
		16 * 60_000,
	);
	expect(load).not.toHaveBeenCalled();
});

it("rejects malformed database configuration", () => {
	for (const value of [
		{ ...schedule, validFrom: "2026-02-30" },
		{ ...schedule, rules: [{ label: "A", weekday: 7 }] },
		{ ...schedule, validThrough: "2025-01-01" },
	])
		expect(garbageScheduleSchema.safeParse(value).success).toBe(false);
});

import {
	applyClosure,
	collectionOpportunity,
	districtClosed,
} from "../../src/application/reminder/collection-check";
it("requires all district rows, both periods, year and weekday to match", () => {
	const title =
		"令和８年度 年末年始の資源回収・ごみ収集日一覧（〒176地区） 年内最終日 年始開始日 可燃 不燃 古紙 プラスチック びん・缶 ペットボトル";
	const all = [
		title,
		"可燃 不燃 古紙 プラスチック びん・缶 ペットボトル",
		...Array.from(
			{ length: 23 },
			(_, i) => `地区${i}名${"12/30(水)".repeat(5)}地区${i}名${"1/4(月)".repeat(5)}`,
		),
	].join("\n");
	expect(districtClosed(all, "176", 2026)).toBe(true);
	expect(districtClosed(all, "176", 2025)).toBe(false);
	expect(districtClosed(all, "179", 2026)).toBe(false);
	for (const bad of [
		all.replace("12/30(水)", "12/31(木)"),
		all.replace("1/4(月)", "1/4(火)"),
		all.slice(0, -5),
		all.replace("地区1名", "地区0名"),
		`${all.replace("可燃", "")}\n可燃について`,
		all.replace("地区0名1/4", "1/4"),
		`${all}\n訂正 1月2日は収集します`,
	])
		expect(districtClosed(bad, "176", 2026)).toBe(false);
});
it("skips routine weeks, preserves manual changes and groups holiday warnings", () => {
	const time = at("2026-12-30T14:00Z");
	expect(collectionOpportunity(at("2026-07-03"), null)).toBeUndefined();
	const state = {
		scope: "2026",
		window: "week",
		next: 0,
		attempts: 1,
		revision: 2,
		status: "ready" as const,
		evidence: { checked: time, expires: time + 5 * 86400000, value: "closed" },
	};
	expect(collectionOpportunity(time, state)).toBeUndefined();
	const confirmed = applyClosure(
		{ ...schedule, overrides: { "2027-01-02": ["振替"] } },
		state,
		time,
	);
	expect(confirmed.overrides["2027-01-02"]).toEqual(["振替"]);
	expect(confirmed.overrides["2027-01-01"]).toEqual([]);
	expect(schedule.overrides).toEqual({});
	const morning = time + 9 * 3600000;
	expect(planGarbageReminder(schedule, time)?.key).toBe(
		planGarbageReminder(schedule, morning)?.key,
	);
	const note = planGarbageReminder(confirmed, time);
	expect(note?.text).toContain("個別設定");
	const changed = { ...confirmed, overrides: { ...confirmed.overrides, "2026-12-31": ["手動"] } };
	expect(planGarbageReminder(changed, time)?.text).toContain("手動");
	const keys = Array.from({ length: 4 }, (_, i) =>
		[time, morning].map((at) => planGarbageReminder(confirmed, at + i * 86400000)?.key),
	).flat();
	expect(new Set(keys)).toHaveLength(3);
	const pending = {
		...state,
		window: "2026-12-30",
		status: "unpublished" as const,
		evidence: undefined,
	};
	const { evidence: _unused, ...noData } = pending;
	const manual = collectionOpportunity(time, noData, true);
	expect(manual?.window).not.toBe(noData.window);
	expect(collectionOpportunity(time, { ...noData, window: manual?.window ?? "" })?.window).toBe(
		manual?.window,
	);
	expect(note?.key).not.toBe(planGarbageReminder(schedule, time)?.key);
	expect(note?.key).toBe(planGarbageReminder(confirmed, morning)?.key);
});

it("delivers the normal collection even when the expiry warning fails", async () => {
	const time = at("2026-10-05T23:00:00Z");
	const push = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(Error("offline"));
	const dependencies = {
		store: { load: async () => ({ ...schedule, validThrough: "2026-10-10" }) },
		ledger: { wasSent: async () => false, markSent: vi.fn() },
		sender: { push },
		groupId: "test",
	};
	await expect(exerciseNotes(dependencies, time, time)).rejects.toThrow("offline");
	expect(push.mock.calls[0]?.[1]).toContain("品目A");
	expect(dependencies.ledger.markSent).toHaveBeenCalledOnce();
});

it("checks only delivery windows and corrects one warning exactly once across the new year", async () => {
	const start = at("2026-12-29T00:00:00+09:00");
	const sent = new Set<string>();
	const push = vi.fn();
	const load = vi.fn().mockResolvedValue(schedule);
	const deps = {
		store: { load },
		sender: { push },
		groupId: "example",
		ledger: {
			wasSent: async (key: string) => sent.has(key),
			markSent: async (key: string) => {
				sent.add(key);
			},
		},
	};
	for (let i = 0; i < 7 * 24 * 12; i++) {
		const now = start + i * 300000;
		if (i === 2 * 24 * 12 + 120) {
			load.mockResolvedValue(
				applyClosure(
					schedule,
					{
						scope: "2026",
						window: "2026-12-31",
						revision: 2,
						attempts: 1,
						status: "ready",
						next: now,
						evidence: { value: "closed", checked: now, expires: now + 4 * 86400000 },
					},
					now,
				),
			);
		}
		await exerciseNotes(deps, now, now);
		await exerciseNotes(deps, now, now);
	}
	expect(load).toHaveBeenCalledTimes(7 * 2 * 2 * 2);
	const notes = push.mock.calls.map((c) => c[1]);
	expect(notes.filter((text) => text.includes("特別日程は未確認"))).toHaveLength(1);
	expect(notes.filter((text) => text.includes("収集がお休み"))).toHaveLength(1);
	expect(notes.filter((text) => text.includes("品目B"))).toHaveLength(0);
	expect(push).toHaveBeenCalledTimes(sent.size);
});

it("keeps collection outside the twelve-item agenda cap and honors disabled evenings", () => {
	const day = "2030-03-01";
	const calendar = {
		events: Array.from({ length: 13 }, (_, i) => ({
			title: String(i),
			start: `${day} 12:00`,
			endExclusive: `${day} 13:00`,
			allDay: false,
		})),
		truncated: false,
	};
	const text = renderAgenda(
		{
			day,
			calendar,
			notifications: [],
			tasks: [],
			now: Date.parse(day),
			collections: [{ text: "架空品目" }],
		},
		false,
	);
	expect(text).toContain("ほか1件");
	expect(text).toContain("架空品目");
	expect(slots({ ...settings, evening: false }, at("2026-10-05T14:00:00Z"))).toEqual([]);
});

import { commonBreak, confirmedPeriod } from "../../src/application/reminder/collection-check";
it("uses actual last and first pickups and invalidates a correction across scope and revision", () => {
	const tables = ["176", "177_178", "179"].map((district, i) => {
		const width = i === 1 ? 4 : 5;
		return [
			`令和8年度年末年始の資源回収・ごみ収集日一覧(〒${district.replace("_", "・")}地区)年内最終日年始開始日`,
			"可燃不燃古紙プラスチックびん・缶ペットボトル".repeat(i ? 4 : 2),
			...Array.from(
				{ length: i ? 42 : 23 },
				(_, j) => `地区${j}名${"12/29(火)".repeat(width)}地区${j}名${"1/5(火)".repeat(width)}`,
			),
		].join("\n");
	});
	const value = commonBreak(tables, 2026);
	expect(value).toEqual({ from: "2026-12-30", through: "2027-01-04" });
	expect(commonBreak(tables.slice(1), 2026)).toBeUndefined();
	const state = {
		scope: "2026/area",
		revision: 2,
		window: "w",
		attempts: 1,
		next: 0,
		status: "ready" as const,
		evidence: { checked: 10, expires: 20, revision: 2, value },
	};
	expect(confirmedPeriod(state, state.scope, 10)).toEqual(value);
	expect(confirmedPeriod(state, "2026/other", 10)).toBeUndefined();
	expect(confirmedPeriod(state, "2027/area", 10)).toBeUndefined();
	expect(confirmedPeriod(state, state.scope, 20)).toBeUndefined();
	expect(confirmedPeriod({ ...state, revision: 3 }, state.scope, 10)).toBeUndefined();
});
import { holidayUrl, verifiedMoves } from "../../src/application/reminder/collection-check";
it("does not infer an unchanged service without source, area, year and completeness proof", () => {
	const scope = "2031/fixture";
	const move = { label: "紙", from: "2031-12-31", to: "2032-01-02", includes: ["段ボール"] };
	const value = { scope, moves: [move], othersUnchanged: true, source: holidayUrl };
	expect(verifiedMoves(value, scope)).toEqual([move]);
	for (const invalid of [
		{ source: "https://example.invalid" },
		{ othersUnchanged: false },
		{ scope: "2031/other" },
		{ moves: [move, move] },
		{ moves: [{ ...move, to: "2031-01-02" }] },
	])
		expect(verifiedMoves({ ...value, ...invalid }, scope)).toBeUndefined();
});
