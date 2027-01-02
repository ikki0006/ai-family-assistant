import { z } from "zod";
import type { CommandTool, ToolCall } from "../../application/ports/read-tools";
import { lineTools, scheduleTools } from "../../application/tools/registry";
import { homeFields } from "../home";
import { type WriteName, scheduleCommand, scheduleInputs } from "./schedule-input";

import { documentTarget, researchPlan, workflowInput, workflowPlan } from "./research-input";
const linePlan = workflowInput.extend({
	...documentTarget,
	once: z.boolean().optional(),
	revise: workflowInput.shape.goal.max(80).optional(),
});
const scheduled = researchPlan.extend({ appendTo: workflowInput.shape.goal.max(80).optional() });
const stop = z.strictObject({ id: z.uuid(), version: z.number().int().positive() });
import { collection } from "./list-input";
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
const remember = z.strictObject({
	family: z.boolean().optional(),
	text: z.string().trim().min(1).max(300),
	rule: z
		.strictObject({
			effect: z.enum(["pause", "collection", "purpose"]),
			target: z.string().trim().min(1).max(100),
			from: z.string().max(10),
			through: z.string().max(10).optional(),
			category: z.string().trim().min(1).max(24).optional(),
		})
		.optional(),
});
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
const settings = z.strictObject({
	...homeFields,
	morning: z.boolean().optional(),
	evening: z.boolean().optional(),
	morningAt: z
		.string()
		.regex(/^([01]\d|2[0-3]):[0-5][05]$/)
		.optional(),
	eveningAt: z
		.string()
		.regex(/^([01]\d|2[0-3]):[0-5][05]$/)
		.optional(),
	weather: z.enum(["tokyo", "saitama", "chiba", "yokohama", "off"]).optional(),
	level: z.enum(["quiet", "standard", "active"]).optional(),
	collectionOnly: z.boolean().optional(),
});
export const settingCommand: CommandTool = {
	name: "change_briefings",
	description:
		"家族の朝夜まとめと声かけの恒久設定を変更する案。自宅の地域はmunicipality（市区町村）、district（町名と数字の丁目まで）。番地や建物名は入れない。最寄りはstation（駅で終える）、徒歩分数はwalkMinutes。天気を拠点に合わせる明示希望時のみweatherLinked=true。明示した変更項目だけ指定、時刻は日本時間HH:mm（5分単位）。時刻だけの指定で有効・無効を変えない。ごみだけの変更はcollectionOnly=trueのみ。単発や曖昧な要望なら質問する。保存には確認が必要。",
	parametersJsonSchema: parameters(settings),
};
export function settingsInput(call: ToolCall) {
	if (call.name !== settingCommand.name) return;
	return settings.safeParse(call.args).data;
}
// The model declaration and the runtime parser must agree on optional fields and bounds.
const publicLookup = z
	.strictObject({
		forecastArea: z.boolean().optional().describe("地域指定なしの天気だけtrue。施設と併用不可。"),
		subject: z
			.string()
			.trim()
			.min(2)
			.max(45)
			.optional()
			.describe("公開施設・行事名1件。記憶との照合は自動。地域・個人名・住所・私称禁止。"),
		availability: z
			.strictObject({
				start: z
					.string()
					.regex(/^\d{4}-\d{2}-\d{2}$/)
					.pipe(z.iso.date()),
				days: z.number().int().min(1).max(31),
			})
			.optional()
			.describe("空きの照合期間。日本時間、外部送信なし。"),
	})
	.refine(({ forecastArea, subject }) => !forecastArea || !subject);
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
				"Google単発予定の確認。日本時間YYYY-MM-DDTHH:mm。本人はowner省略、他は確定名。指定時のみcalendar。title,startは元の値。createはend必須、updateは変更分をnewTitle,newStart,endに入れる。終了省略は元の長さを維持。",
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
		if (name !== "search_web") tools.push({ name, description: lineTools[name] });
		else if (search)
			tools.push({
				name,
				description: lineTools[name],
				parametersJsonSchema: parameters(publicLookup),
			});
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
				"未来のWeb調査。日本時間at、単発days=1、毎日は最大30日。queryと比較用extraQueryに個人情報禁止。追記指定時のみappendToに資料名・特徴語・リンクなら「直前」。不明点は確認。",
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
	if (name === "search_web") return { kind: name, ...publicLookup.parse(args) } as const;
	if (name === "remember") return { kind: "remember" as const, ...remember.parse(args) };
	z.strictObject({}).parse(args);
	if (name === "inspect_code" || name === "propose_improvement") return { kind: name } as const;
	throw new Error("Unknown action");
}
