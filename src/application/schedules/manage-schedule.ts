import { formatJst } from "../../domain/reminders/recurrence";
import type { FamilyProfile, FamilyProfiles } from "../ports/family-profiles";
import type { FamilyTasks } from "../ports/family-tasks";
import type { ReminderRepository } from "../ports/reminder-repository";
import type { ScheduleCommand } from "../ports/schedule-command";
import { createReminder, describeReminder, manageReminders } from "../reminders/manage-reminders";
import { manageTasks, taskInventory } from "../tasks/manage-tasks";

export type { ScheduleCommand } from "../ports/schedule-command";
export interface ScheduleContext {
	channel?: "line" | "mcp";
	onRegistration?: (event: string, result: "registered" | "rejected" | "unknown") => void;
	group: string;
	actor: string;
	tasks: FamilyTasks;
	profiles: FamilyProfiles;
	reminders: ReminderRepository;
	now: number;
}
function resolveAssignees(names: string[], actor: string, profiles: FamilyProfile[]) {
	const assignees: string[] = [];
	for (const name of names) {
		const matches = profiles.filter((p) => p.names.includes(name));
		const speaker =
			name === "自分" ? actor : matches.length === 1 ? matches[0]?.speaker : undefined;
		if (!speaker) return null;
		assignees.push(speaker);
	}
	return assignees;
}
async function taskCommand(
	ctx: ScheduleContext,
	command: Extract<ScheduleCommand, { type: "create_task" | "complete_task" | "change_task" }>,
) {
	const { group, actor, tasks, now } = ctx;
	const event = ctx.channel === "line" ? command.key : `mcp:task:${command.key}`;
	if (command.type === "create_task") {
		const profiles = await ctx.profiles.list(group);
		const assignees = resolveAssignees(command.names, actor, profiles);
		if (!assignees)
			return "担当者を特定できません。LINEの確定済みの呼び名か、本人連携済みなら「自分」を指定してください。";
		return manageTasks(
			tasks,
			group,
			event,
			{ op: "create", ...command.entry, assignees },
			actor,
			profiles,
			now,
		);
	}
	const { id, version } = command;
	if (command.type === "complete_task") {
		const task = (await tasks.load(group)).tasks.find((t) => t.id === id);
		const occurrence = task?.occurrences.find(
			(o) => o.speaker === actor && formatJst(o.dueAt) === command.due,
		);
		if (!occurrence) return "その期限にあなたの担当分はありません。";
		return manageTasks(
			tasks,
			group,
			event,
			{ op: "complete", id, occurrenceId: occurrence.id },
			actor,
			[],
			now,
			version,
		);
	}
	return manageTasks(tasks, group, event, { op: command.op, id }, actor, [], now, version);
}

async function register(
	ctx: ScheduleContext,
	command: Extract<ScheduleCommand, { type: "create_reminder" }>,
) {
	const event = ctx.channel === "line" ? command.key : `mcp:reminder:${command.key}`;
	const report =
		ctx.channel === "line" && command.entry.kind === "once" ? ctx.onRegistration : undefined;
	report?.(event, "unknown");
	const result = await createReminder(
		ctx.reminders,
		ctx.group,
		event,
		{ action: "create", ...command.entry },
		ctx.now,
	);
	report?.(event, result.registered ? "registered" : "rejected");
	return result.text;
}

export async function manageSchedule(
	ctx: ScheduleContext,
	command: ScheduleCommand,
): Promise<string> {
	const { group, now, tasks, reminders } = ctx;
	switch (command.type) {
		case "tasks": {
			const state = await tasks.load(group);
			const lines = state.tasks.map(
				(t) => `ID: ${t.id}\n${taskInventory({ version: state.version, tasks: [t] }, now)}`,
			);
			return `version: ${state.version}（日本時間）\n${lines.join("\n\n") || "登録されたタスクはありません。"}`;
		}
		case "reminders": {
			const rows = await reminders.list(group);
			return (
				rows.map((r) => `ID: ${r.id} version: ${r.version}\n${describeReminder(r)}`).join("\n\n") ||
				"登録されたリマインドはありません。"
			);
		}
		case "create_task":
		case "complete_task":
		case "change_task":
			return taskCommand(ctx, command);
		case "create_reminder":
			return register(ctx, command);
		default: {
			const action =
				command.type === "update_reminder"
					? {
							action: "update" as const,
							id: command.id,
							version: command.version,
							...command.entry,
						}
					: { action: command.op, id: command.id, version: command.version };
			return (
				(await manageReminders(
					reminders,
					group,
					ctx.channel === "line" ? command.key : `mcp:reminder:${command.key}`,
					action,
					now,
				)) ?? "操作を確認してください。"
			);
		}
	}
}
