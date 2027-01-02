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

it("skips non-collection dates across year boundaries, expired schedules and unrelated times", () => {
	expect(planGarbageReminder(schedule, at("2026-12-30T14:00:00Z"))).toBeNull();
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

it("uses normal weekdays all year, unless paused or explicitly overridden", () => {
	const regular = {
		...schedule,
		rules: [4, 5, 6, 0].map((weekday) => ({ weekday, label: "通常" })),
	};
	const paused = { ...regular, pauses: [{ from: "2026-12-31", through: "2027-01-02" }] };
	for (const day of ["2026-12-31", "2027-01-01", "2027-01-02", "2027-01-03"]) {
		for (const evening of [false, true]) {
			expect(collectionNotice(regular, day, evening)?.text).toContain("通常");
			expect(collectionNotice(paused, day, evening)?.text).toBe(
				day === "2027-01-03" ? collectionNotice(regular, day, evening)?.text : undefined,
			);
		}
	}
	expect(
		collectionNotice({ ...paused, overrides: { "2027-01-01": ["振替"] } }, "2027-01-01", false)
			?.text,
	).toContain("振替");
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
