import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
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
const entrySchema = z.object(schedule);
function fields({ day, month, ...rest }: z.infer<typeof entrySchema>) {
	return {
		...rest,
		...(day === undefined ? {} : { day }),
		...(month === undefined ? {} : { month }),
	};
}

const key = z
	.string()
	.regex(/^[A-Za-z0-9_-]{8,64}$/)
	.describe("操作ごとに新しい一意のキー。再送時だけ同じ値");
const target = {
	key,
	id: z.string().min(1).max(300),
	version: z.number().int().positive().describe("直前の一覧のversion"),
};
const status = z.object({ ...target, op: z.enum(["pause", "resume", "delete"]) }).strict();
function options(description: string, write = false, destructive = false) {
	return {
		description,
		annotations: { readOnlyHint: !write, destructiveHint: destructive, openWorldHint: false },
		_meta: { securitySchemes: [{ type: "oauth2" }] },
	};
}
export function scheduleServer(
	run: (command: ScheduleCommand) => Promise<string>,
	write: boolean,
	linked: boolean,
) {
	const server = new McpServer({ name: "family-schedules", version: "1.0.0" });
	async function call(command: ScheduleCommand) {
		try {
			return { content: [{ type: "text" as const, text: await run(command) }] };
		} catch {
			return {
				isError: true,
				content: [
					{ type: "text" as const, text: "予定を確認できませんでした。一覧を確認してください。" },
				],
			};
		}
	}
	server.registerTool(
		"list_tasks",
		{
			...options("家族LINEの担当者別の未完了タスクと予定。日時は日本時間。"),
			inputSchema: z.object({}).strict(),
		},
		() => call({ type: "tasks" }),
	);
	server.registerTool(
		"list_reminders",
		{
			...options("家族LINEのリマインダーと次回通知日時を一覧表示。"),
			inputSchema: z.object({}).strict(),
		},
		() => call({ type: "reminders" }),
	);
	if (!write) return server;
	server.registerTool(
		"create_task",
		{
			...options(
				"完了まで毎日家族LINEへ通知。担当は確定済みの呼び名、本人連携時は「自分」も可。",
				true,
			),
			inputSchema: z
				.object({
					key,
					...schedule,
					names: z.array(z.string().trim().min(1).max(80)).min(1).max(6),
				})
				.strict(),
		},
		({ key, names, ...entry }) => call({ type: "create_task", key, names, entry: fields(entry) }),
	);
	server.registerTool(
		"create_reminder",
		{
			...options("家族LINEに単発または定期通知を登録。完了管理なし。", true),
			inputSchema: z.object({ key, ...schedule }).strict(),
		},
		({ key, ...entry }) => call({ type: "create_reminder", key, entry: fields(entry) }),
	);
	server.registerTool(
		"update_reminder",
		{
			...options("家族LINEの通知の内容と日時・周期をまとめて変更。", true, true),
			inputSchema: z.object({ ...target, ...schedule }).strict(),
		},
		({ key, id, version, ...entry }) =>
			call({ type: "update_reminder", key, id, version, entry: fields(entry) }),
	);
	server.registerTool(
		"change_task",
		{
			...options("家族タスク全体の停止・再開・削除。削除前に確認する。", true, true),
			inputSchema: status,
		},
		(args) => call({ type: "change_task", ...args }),
	);
	server.registerTool(
		"change_reminder",
		{
			...options("家族の通知の停止・再開・削除。削除前に確認する。", true, true),
			inputSchema: status,
		},
		(args) => call({ type: "change_reminder", ...args }),
	);
	if (linked)
		server.registerTool(
			"complete_task",
			{
				...options("本人が完了したと伝えた期限の担当分だけを完了。", true),
				inputSchema: z
					.object({
						...target,
						due: z
							.string()
							.regex(/^\d{4}-\d\d-\d\d \d\d:\d\d$/)
							.describe("一覧の期限 YYYY-MM-DD HH:mm（日本時間）"),
					})
					.strict(),
			},
			(args) => call({ type: "complete_task", ...args }),
		);
	return server;
}
