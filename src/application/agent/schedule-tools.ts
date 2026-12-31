import { scheduleContext } from "../conversation/schedule-context";
import type { FamilyTasks } from "../ports/family-tasks";
import type { GarbageScheduleStore } from "../ports/garbage-schedule";
import type { ReadTool } from "../ports/read-tools";
import type { ReminderRepository } from "../ports/reminder-repository";
import { taskInventory } from "../tasks/manage-tasks";
import { garbageTool, scheduleReads } from "../tools/registry";

export function scheduleReadTools(
	group: string,
	question: string,
	now: number,
	repos: { tasks: FamilyTasks; reminders: ReminderRepository; garbage: GarbageScheduleStore },
): ReadTool[] {
	const tools: ReadTool[] = scheduleReads().map(({ name, description, command }) => ({
		name,
		description,
		async read() {
			if (command.type === "tasks") {
				const inventory = taskInventory(await repos.tasks.load(group), now);
				return JSON.stringify({
					inventory: inventory.slice(0, 2000),
					truncated: inventory.length > 2000,
				});
			}
			return JSON.stringify(
				scheduleContext(
					await repos.reminders.list(group),
					await repos.garbage.load().catch(() => null),
					question,
					now,
				),
			);
		},
	}));
	tools.push({
		...garbageTool,
		async read() {
			return JSON.stringify(scheduleContext([], await repos.garbage.load(), question, now));
		},
	});
	return tools;
}
