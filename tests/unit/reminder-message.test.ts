import { expect, it } from "vitest";
import { prepareSchedule, scheduleConfirmation } from "../../src/application/agent/approval-policy";
import { reminderMessage } from "../../src/application/reminders/deliver-reminder";
import { eventTime } from "../../src/domain/reminders/event-time";
import { parseLineCommand } from "../../src/presentation/tools/line-input";
const start = Date.parse("2030-01-01T00:15:00+09:00");
it("uses the actual send date across JST midnight and New Year", () => {
	expect(reminderMessage("集合", start, start - 16 * 60000)).toContain("明日0時15分");
	expect(reminderMessage("集合", start, start - 14 * 60000)).toContain("今日0時15分");
	expect(reminderMessage("集合", start, start - 2 * 86400000)).toContain("2030-01-01 0時15分");
});
it("does not wrap a complete sentence or a legacy label in another sentence", () => {
	for (const title of ["準備する時間ですよ", "出発しましょう。", "鍵の確認"])
		expect(reminderMessage(title, null, start)).toBe(`🔔 ${title}`);
});
it("carries separate times through LINE tools and keeps the lead time on subsequent occurrences", () => {
	const args = {
		kind: "weekly",
		at: "2029-12-31T23:45:00+09:00",
		eventAt: "2030-01-01T00:15:00+09:00",
		title: "準備しましょう。",
	};
	expect(parseLineCommand({ name: "create_reminder", args }, "event")).toMatchObject({
		command: { entry: args },
	});
	const week = 7 * 86400000;
	expect(
		eventTime({
			id: "a",
			group_id: "g",
			title: args.title,
			kind: "weekly",
			anchor_at: Date.parse(args.at),
			next_at: Date.parse(args.at) + week,
			event_at: start,
			status: "active",
			version: 2,
			last_event: "a",
		}),
	).toBe(start + week);
});
it("freezes the event date before a LINE confirmation can cross midnight", () => {
	const command = prepareSchedule(
		{
			type: "create_reminder",
			key: "request1",
			entry: {
				title: "明日19時の展示会へ",
				kind: "once",
				interval: 1,
				at: "2030-01-01T18:30:00+09:00",
			},
		},
		start - 16 * 60000,
	);
	const approval = scheduleConfirmation(command, undefined, true)?.operation;
	expect(approval?.question).toContain("通知 2030-01-01 18:30、予定開始 2030-01-01 19:00");
	expect(approval?.change).toMatchObject({
		command: { entry: { title: "展示会へ", eventAt: "2030-01-01T19:00:00+09:00" } },
	});
});

it("prefers the structured start to a relative date in the title", () => {
	const eventAt = "2030-01-01T20:00:00+09:00";
	const command = prepareSchedule(
		{
			type: "create_reminder",
			key: "request2",
			entry: {
				title: " 明日19時の展示会へ ",
				eventAt,
				kind: "once",
				interval: 1,
				at: "2030-01-01T18:30:00+09:00",
			},
		},
		start - 16 * 60000,
	);
	expect(command).toMatchObject({ entry: { title: "展示会へ", eventAt } });
});
