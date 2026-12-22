import { z } from "zod";
import type { CommandTool, ToolCall } from "../../application/ports/read-tools";
import { lineTools, scheduleTools } from "../../application/tools/registry";
import { type WriteName, scheduleCommand, scheduleInputs } from "./schedule-input";

const collection = z.strictObject({
	op: z.enum(["show", "create", "rename", "delete", "add", "edit", "remove"]),
	listId: z.string().min(1).max(256).optional(),
	itemId: z.string().min(1).max(256).optional(),
	name: z.string().trim().min(1).max(40).optional(),
	text: z.string().trim().min(1).max(100).optional(),
	note: z.string().max(300).optional(),
	page: z.number().int().min(1).max(20).optional(),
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
export function lineCommands(search: boolean): CommandTool[] {
	const tools: CommandTool[] = (Object.keys(scheduleInputs) as WriteName[]).map((name) => {
		const afterRead = requires[name];
		return {
			name,
			description: scheduleTools[name].description,
			parametersJsonSchema: parameters(scheduleInputs[name]),
			...(afterRead ? { afterRead } : {}),
		};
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
	return tools;
}

export function parseLineCommand({ name, args }: ToolCall, event: string) {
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
