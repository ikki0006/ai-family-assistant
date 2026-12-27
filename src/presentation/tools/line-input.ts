import { z } from "zod";
import type { CommandTool, ToolCall } from "../../application/ports/read-tools";
import { lineTools, scheduleTools } from "../../application/tools/registry";
import { type WriteName, scheduleCommand, scheduleInputs } from "./schedule-input";

import { researchPlan, workflowInput, workflowPlan } from "./research-input";
const linePlan = workflowInput.extend({
	space: workflowInput.shape.goal.max(40).optional(),
	once: z.boolean().optional(),
	revise: workflowInput.shape.goal.max(80).optional(),
	update: z.strictObject({ key: z.uuid(), version: z.number().int().positive() }).optional(),
});
const scheduled = researchPlan.extend({ appendTo: workflowInput.shape.goal.max(80).optional() });
const stop = z.strictObject({ id: z.uuid(), version: z.number().int().positive() });
const collection = z.strictObject({
	op: z.enum(["show", "create", "rename", "delete", "add", "edit", "remove"]),
	listId: z.string().min(1).max(256).optional(),
	itemId: z.string().min(1).max(256).optional(),
	name: z.string().trim().min(1).max(40).optional(),
	text: z.string().trim().min(1).max(100).optional(),
	note: z.string().max(300).optional(),
	page: z.number().int().min(1).max(20).optional(),
});
const localTime = z.iso.datetime({ local: true, precision: -1 }).refine((v) => v.length === 16);
const title = z
	.string()
	.trim()
	.min(1)
	.max(100)
	.regex(/^[^\r\n]+$/u);
const calendarIntent = z.strictObject({
	op: z.enum(["create", "update", "delete"]),
	owner: title.optional(),
	calendar: z.string().trim().min(1).max(150).optional(),
	title,
	start: localTime,
	end: localTime.optional(),
	newStart: localTime.optional(),
	newTitle: title.optional(),
});
const remember = z.strictObject({ text: z.string().trim().min(1).max(300) });
const requires: Partial<Record<WriteName, string>> = {
	update_reminder: "list_reminders",
	change_reminder: "list_reminders",
	change_task: "list_tasks",
	complete_task: "list_tasks",
};
function parameters(schema: z.ZodObject) {
	const { $schema, ...json } = z.toJSONSchema(schema, { io: "input" });
	return json;
}
export function lineCommands(search: boolean, calendar = false): CommandTool[] {
	const tools: CommandTool[] = (Object.keys(scheduleInputs) as WriteName[]).map((name) => {
		const afterRead = requires[name];
		return {
			name,
			description: scheduleTools[name].description,
			parametersJsonSchema: parameters(scheduleInputs[name]),
			...(afterRead ? { afterRead } : {}),
		};
	});
	if (calendar)
		tools.push({
			name: "propose_calendar_change",
			description:
				"Googleカレンダーの単発予定を追加・変更・削除する前の確認。日時は日本時間 YYYY-MM-DDTHH:mm。ownerは本人なら省略、他の人なら確定した呼び名。calendarは指定された場合だけ。createはtitle,start,end必須。update/deleteは元のtitle,start必須。updateは新しい値だけnewTitle,newStart,endで指定。終了省略は元の長さを維持。日時や対象が不明なら先に聞く。",
			parametersJsonSchema: parameters(calendarIntent),
		});
	tools.push(
		{
			name: "manage_collection",
			description: lineTools.manage_collection,
			parametersJsonSchema: parameters(collection),
			afterRead: "list_collections",
		},
		{
			name: "remember",
			description: lineTools.remember,
			parametersJsonSchema: parameters(remember),
		},
	);
	for (const name of ["inspect_code", "propose_improvement", "search_web"] as const) {
		if (name !== "search_web" || search) tools.push({ name, description: lineTools[name] });
	}
	tools.push({
		name: "plan_job",
		description: lineTools.plan_job,
		parametersJsonSchema: parameters(linePlan),
	});
	if (search)
		tools.push({
			name: "schedule_research",
			description:
				"未来のWeb調査・監視を提案。goalは条件、queryは個人情報なしの検索語、比較が必要なら追加検索語extraQueryを1件まで提案、atは開始日時 YYYY-MM-DDTHH:mm:00+09:00、daysは単発1、毎日なら日数（最大30）。既存の保存資料に変化を自動追記する明示依頼だけappendToに依頼文中の資料名や特徴語を入れる。リンク指定なら「直前」。不明点は先に尋ねる。",
			parametersJsonSchema: parameters(scheduled),
		});
	tools.push({
		name: "stop_research",
		description: "同じ話題の調査の停止を提案。提示済みのidとversionを使う。",
		parametersJsonSchema: parameters(stop),
	});
	return tools;
}

export function lineWorkflowPlan(args: unknown) {
	const { update, space, once, revise, ...input } = linePlan.parse(args);
	if (revise && update) throw Error("Ambiguous revision");
	return {
		...workflowPlan(input),
		...(update ? { update } : revise ? { revise } : { space, once }),
	};
}

export function parseLineCommand({ name, args }: ToolCall, event: string) {
	if (name === "propose_calendar_change")
		return { kind: "calendar" as const, intent: calendarIntent.parse(args) };
	if (name === "plan_job") return { kind: "research" as const, plan: lineWorkflowPlan(args) };
	if (name === "schedule_research") {
		const { appendTo, ...plan } = scheduled.parse(args);
		return { kind: "research" as const, plan: appendTo ? { ...plan, revise: appendTo } : plan };
	}
	if (name === "stop_research") return { kind: "stop_research" as const, ...stop.parse(args) };
	if (Object.hasOwn(scheduleInputs, name))
		return { kind: "schedule" as const, command: scheduleCommand(name as WriteName, args, event) };
	if (name === "manage_collection")
		return { kind: "collection" as const, action: collection.parse(args) };
	if (name === "remember") return { kind: "remember" as const, text: remember.parse(args).text };
	z.strictObject({}).parse(args);
	if (name === "search_web" || name === "inspect_code" || name === "propose_improvement")
		return { kind: name } as const;
	throw new Error("Unknown action");
}
