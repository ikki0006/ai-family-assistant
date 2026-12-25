import { expect, it } from "vitest";
import { listView, taskView } from "../../web/src/application/list";
import { type Reminder, calendar, startText } from "../../web/src/domain/reminder";

const now = Date.parse("2026-12-31T23:00:00+09:00");
const first: Reminder = {
	status: "active",
	notificationAt: now,
	eventAt: now + 3600000,
	title: "映画",
	recurring: false,
	recurrence: "単発",
};
it("groups in Tokyo across midnight and shows the actual event day", () => {
	const next = { ...first, title: "お参り", notificationAt: now + 7200000 };
	const data = listView([next, first], "active", "", now);
	expect(data.featured).toEqual(first);
	expect(data.groups[0]?.day.label).toBe("明日");
	expect(data.groups[0]?.day.key).toBe("2027-01-01");
	expect(calendar(next.notificationAt, now + 3600000).label).toBe("今日");
	expect(startText(first)).toContain("2027年1/1");
	expect(startText(first)).toContain("00:00 開始");
});
it("filters before selecting the next notification and keeps the counts stable", () => {
	const items: Reminder[] = [{ ...first, status: "paused" }, first, { ...first, status: "done" }];
	expect(listView(items, "active", "存在しない", now)).toEqual({
		counts: { active: 1, paused: 1, done: 1 },
		featured: undefined,
		groups: [],
	});
	expect(listView(items, "active", "映画", now).groups[0]?.rows).toEqual([first]);
	expect(listView(items, "paused", "", now).featured).toBeUndefined();
});

it("keeps finished reminders in reverse order within each Tokyo day", () => {
	const firstDone = { ...first, status: "done" as const };
	const last = { ...firstDone, notificationAt: now + 60000 };
	const next = { ...firstDone, notificationAt: now + 3600000 };
	const view = listView([firstDone, next, last], "done", "", now);
	expect(view.groups.map((g) => g.rows)).toEqual([[next], [last, firstDone]]);
});

it("groups assignees by deadline, retaining counts and separating completed members", () => {
	const members = [
		{ name: "A", dueAt: now + 3600000, pending: 0 },
		{ name: "B", dueAt: now, pending: 2 },
		{ name: "C", dueAt: null, pending: 0 },
		{ name: "D", dueAt: now, pending: 1 },
	];
	const { groups, completed } = taskView(
		[{ title: "掃除", status: "paused", recurrence: "毎週", members }],
		now,
	);
	expect(groups.map((g) => g.day.label)).toEqual(["今日", "明日"]);
	expect(groups[0]?.rows).toMatchObject([
		{ at: now, status: "paused", members: [members[1], members[3]] },
	]);
	expect(groups[1]?.rows[0]?.members).toEqual([members[0]]);
	expect(completed[0]?.members).toEqual([members[2]]);
});
