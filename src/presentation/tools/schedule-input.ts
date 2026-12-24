import { z } from "zod";
import type { ScheduleCommand } from "../../application/schedules/manage-schedule";
const schedule = {
	title: z.string().trim().min(1).max(200).describe("家族のLINEに通知する具体的な行動"),
	at: z
		.string()
		.regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d:00\+09:00$/)
		.describe("初回の未来日時。日本時間 YYYY-MM-DDTHH:mm:00+09:00。不明なら確認する"),
	kind: z.enum(["once", "daily", "weekly", "monthly", "yearly"]),
	interval: z.number().int().min(1).max(100).default(1),
	day: z.number().int().min(1).max(31).optional().describe("毎月・毎年で必須。月末は31"),
	month: z.number().int().min(1).max(12).optional().describe("毎年のみ必須"),
};
const reminder = {
	...schedule,
	title: schedule.title.describe(
		"通知時にそのまま送る行動や予定の内容。登録時の相対日付や開始時刻は含めない",
	),
	at: schedule.at.describe("初回通知日時（日本時間 YYYY-MM-DDTHH:mm:00+09:00）"),
	eventAt: schedule.at
		.optional()
		.describe(
			"予定の初回開始日時。通知とは別に判明した場合のみ日本時間で指定。繰り返しは通知からの時間差を保つ",
		),
};
const entrySchema = z.object(reminder);
function fields({ day, month, eventAt, ...rest }: z.infer<typeof entrySchema>) {
	return {
		...rest,
		...(eventAt === undefined ? {} : { eventAt }),
		...(day === undefined ? {} : { day }),
		...(month === undefined ? {} : { month }),
	};
}

export const key = z
	.string()
	.regex(/^[A-Za-z0-9_-]{8,64}$/)
	.describe("操作ごとに新しい一意のキー。再送時だけ同じ値");
const target = {
	id: z.string().min(1).max(300),
	version: z.number().int().positive().describe("直前の一覧のversion"),
};
const status = z.object({ ...target, op: z.enum(["pause", "resume", "delete"]) }).strict();

export const scheduleInputs = {
	create_task: z.strictObject({
		...schedule,
		names: z.array(z.string().trim().min(1).max(80)).min(1).max(6),
	}),
	create_reminder: z.strictObject(reminder),
	update_reminder: z.strictObject({ ...target, ...reminder }),
	change_task: status,
	change_reminder: status,
	complete_task: z.strictObject({
		...target,
		due: z
			.string()
			.regex(/^\d{4}-\d\d-\d\d \d\d:\d\d$/)
			.describe("一覧の期限 YYYY-MM-DD HH:mm（日本時間）"),
	}),
};
export type WriteName = keyof typeof scheduleInputs;
export function scheduleCommand(type: WriteName, raw: unknown, key: string): ScheduleCommand {
	switch (type) {
		case "create_task": {
			const { names, ...entry } = scheduleInputs[type].parse(raw);
			return { type, key, names, entry: fields(entry) };
		}
		case "create_reminder":
			return { type, key, entry: fields(scheduleInputs[type].parse(raw)) };
		case "update_reminder": {
			const { id, version, ...entry } = scheduleInputs[type].parse(raw);
			return { type, key, id, version, entry: fields(entry) };
		}
		case "complete_task":
			return { type, key, ...scheduleInputs[type].parse(raw) };
		default:
			return { type, key, ...scheduleInputs[type].parse(raw) };
	}
}
