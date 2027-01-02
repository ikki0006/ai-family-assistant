import { type Candidate, type PriorItem, positions } from "../../domain/threads/delivered-order";
import { collectionRows } from "../lists/manage-lists";
import type { ListAction } from "../lists/manage-lists";
import { scopedFacts } from "../memory/memory-commands";
import type { FamilyLists, ListState } from "../ports/family-lists";
import type { GarbageScheduleStore } from "../ports/garbage-schedule";
import type { LongTermMemory } from "../ports/long-term-memory";
import type { ReadTool } from "../ports/read-tools";
import type { ScheduleCommand } from "../ports/schedule-command";
import { scheduleReadTools } from "./schedule-tools";

import { reminderRows, taskRows } from "../schedules/inventory";
import type { ScheduleContext } from "../schedules/manage-schedule";
import { lineTools, scheduleTools } from "../tools/registry";

export type Repositories = ScheduleContext & {
	lists: FamilyLists;
	memory: LongTermMemory;
	garbage: GarbageScheduleStore;
};

// The inventory belongs to one turn only. A model cannot target an unseen row.
export function lineInventory(
	ctx: Repositories,
	question: string,
	readOnly = false,
	references?: { prior: PriorItem[]; capture: (rows: Candidate[]) => void },
) {
	const { group, now } = ctx;
	const tasks = new Map<string, { version: number; title: string }>();
	const reminders = new Map<string, { version: number; title: string }>();
	let state: ListState | undefined;
	const schedule = scheduleReadTools(group, question, now, ctx);
	const inventory: ReadTool[] = [
		{
			name: "list_tasks",
			confirms: "schedule",
			description: scheduleTools.list_tasks.description,
			summary: (out) => `タスクは${JSON.parse(out).length}件を確認しました。`,
			async read() {
				const { rows } = await taskRows(ctx.tasks, group, now);
				return JSON.stringify(
					rows.map(({ title, id, version, details }) => {
						tasks.set(id, { title, version });
						return { id, version, details };
					}),
				);
			},
		},
		{
			name: "list_reminders",
			confirms: "schedule",
			description: scheduleTools.list_reminders.description,
			summary: (out) => `通知は${JSON.parse(out).length}件を確認しました。`,
			async read() {
				const rows = await reminderRows(ctx.reminders, group);
				return JSON.stringify(
					rows.map(({ title, id, version, details }) => {
						reminders.set(id, { title, version });
						return { id, version, details };
					}),
				);
			},
		},
	];
	const reads: ReadTool[] = [
		...schedule.map((tool) =>
			readOnly ? tool : (inventory.find((item) => item.name === tool.name) ?? tool),
		),
		{
			name: "list_collections",
			description: lineTools.list_collections,
			summary: (out) => {
				const data = JSON.parse(out);
				return `共有リストは${(data.lists ?? data).length}件を確認しました。`;
			},
			async read() {
				state = await ctx.lists.load(group);
				const lists = collectionRows(state);
				const version = state.version;
				const rows = lists.flatMap((list) =>
					list.items.map(({ id, text }, index) => ({
						id,
						label: text,
						version,
						collection: list.id,
						rank: index + 1,
					})),
				);
				references?.capture(rows);
				if (!references?.prior.length) return JSON.stringify(lists);
				return JSON.stringify({ lists, deliveredOrder: positions(references.prior, rows) });
			},
		},
		{
			name: "list_memories",
			description: lineTools.list_memories,
			async read() {
				const facts = scopedFacts(await ctx.memory.list(group, now), ctx.actor, now);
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
