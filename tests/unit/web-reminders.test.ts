import { expect, it } from "vitest";
import { listView } from "../../web/src/application/list";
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
