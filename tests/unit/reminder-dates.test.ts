import { expect, it } from "vitest";
import { reminderDates } from "../../src/application/agent/reminder-dates";
const entry = {
	kind: "once" as const,
	interval: 1,
	at: "2032-03-01T08:00:00+09:00",
	title: "展示会に行く準備",
	eventAt: "2032-03-01T09:00:00+09:00",
};
const create = { type: "create_reminder" as const, key: "example1", entry };
const occurredAt = Date.parse("2032-02-29T03:59:59+09:00");
it("anchors an early-morning request to its original JST timestamp, preserving the lead and version", () => {
	const command = { ...create, type: "update_reminder" as const, id: "test", version: 3 };
	const result = reminderDates(
		command,
		{ text: "明日の9時の展示会、1時間前に変更して", occurredAt },
		occurredAt + 5000,
		"展示会",
	);
	expect(result?.options[0]?.command).toEqual({
		...command,
		entry: { ...entry, at: "2032-02-29T08:00:00+09:00", eventAt: "2032-02-29T09:00:00+09:00" },
	});
	expect(result?.options[1]?.command).toEqual(command);
});
it("keeps absolute dates, daytime, and recurring schedules on the usual path", () => {
	for (const text of ["今日8時", "明日３月１日の８時", "明日(3/1)の8時", "2023-03-01"])
		expect(reminderDates(create, { text, occurredAt }, occurredAt)).toBeUndefined();
	for (const time of [occurredAt + 1000, occurredAt - 4 * 3600000])
		expect(reminderDates(create, { text: "明日8時", occurredAt: time }, time)).toBeUndefined();
	expect(
		reminderDates(
			{ ...create, entry: { ...entry, kind: "daily" } },
			{ text: "明日から毎日", occurredAt },
			occurredAt,
		),
	).toBeUndefined();
});
it("never offers a past notification and still asks before committing tomorrow", () => {
	const command = { ...create, entry: { ...entry, at: "2032-03-01T03:00:00+09:00" } };
	expect(
		reminderDates(command, { text: "あすの朝", occurredAt }, occurredAt)?.options.map(
			(o) => o.command,
		),
	).toEqual([command]);
});
