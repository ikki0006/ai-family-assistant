import { scheduleContext } from "../conversation/schedule-context";
import type { ListAction } from "../lists/manage-lists";
import type { FamilyLists, ListState } from "../ports/family-lists";
import type { GarbageScheduleStore } from "../ports/garbage-schedule";
import type { LongTermMemory } from "../ports/long-term-memory";
import type { ReadTool } from "../ports/read-tools";
import { describeReminder } from "../reminders/manage-reminders";
import type { ScheduleCommand, ScheduleContext } from "../schedules/manage-schedule";
import { taskInventory } from "../tasks/manage-tasks";
import { garbageTool, lineTools, scheduleTools } from "../tools/registry";

export type Repositories = ScheduleContext & {
	lists: FamilyLists;
	memory: LongTermMemory;
	garbage: GarbageScheduleStore;
};

// The inventory belongs to one turn only. A model cannot target an unseen row.
export function lineInventory(ctx: Repositories, question: string) {
	const { group, now } = ctx;
	const tasks = new Map<string, { version: number; title: string }>();
	const reminders = new Map<string, { version: number; title: string }>();
	let state: ListState | undefined;
	const reads: ReadTool[] = [
		{
			name: "list_tasks",
			description: scheduleTools.list_tasks.description,
			async read() {
				const { tasks: rows, version } = await ctx.tasks.load(group);
				return JSON.stringify(
					rows.map((t) => {
						tasks.set(t.id, { version, title: t.title });
						return { id: t.id, version, details: taskInventory({ version, tasks: [t] }, now) };
					}),
				);
			},
		},
		{
			name: "list_reminders",
			description: scheduleTools.list_reminders.description,
			async read() {
				const rows = await ctx.reminders.list(group);
				return JSON.stringify(
					rows.map((r) => {
						reminders.set(r.id, { version: r.version, title: r.title });
						return { id: r.id, version: r.version, details: describeReminder(r) };
					}),
				);
			},
		},
		{
			...garbageTool,
			async read() {
				return JSON.stringify(scheduleContext([], await ctx.garbage.load(), question, now));
			},
		},
		{
			name: "list_collections",
			description: lineTools.list_collections,
			async read() {
				state = await ctx.lists.load(group);
				return JSON.stringify(
					state.lists.map(({ id, name, aliases, items }) => ({
						id,
						name,
						aliases,
						items: items.map((i) => ({ id: i.id, text: i.text })),
					})),
				);
			},
		},
		{
			name: "list_memories",
			description: lineTools.list_memories,
			async read() {
				const facts = await ctx.memory.list(group, now);
				return JSON.stringify({
					facts: facts.slice(0, 30).map(({ text, expiresAt }) => ({ text, expiresAt })),
					truncated: facts.length > 30,
				});
			},
		},
	];
	return {
		reads,
		validate(command: ScheduleCommand) {
			if (!("id" in command)) return;
			const rows =
				command.type === "change_task" || command.type === "complete_task" ? tasks : reminders;
			const target = rows.get(command.id);
			if (target?.version !== command.version) throw new Error("Unseen or stale target");
			return target.title;
		},
		listTarget(action: ListAction) {
			if (!state) throw new Error("Missing list inventory");
			const list = state.lists.find((l) => l.id === action.listId);
			if (action.op !== "create" && !(action.op === "show" && !action.listId) && !list)
				throw new Error("Unknown list");
			if (
				(action.op === "edit" || action.op === "remove") &&
				!list?.items.some((i) => i.id === action.itemId)
			)
				throw new Error("Unknown item");
			return { version: state.version, list };
		},
	};
}
