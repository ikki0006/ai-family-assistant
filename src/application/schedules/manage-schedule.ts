import { formatJst } from "../../domain/reminders/recurrence";
import { taskAt } from "../../domain/tasks/task";
import type { FamilyProfile, FamilyProfiles } from "../ports/family-profiles";
import type { FamilyTasks } from "../ports/family-tasks";
import type { ReminderRepository } from "../ports/reminder-repository";
import type { ScheduleCommand } from "../ports/schedule-command";
import { createReminder, executeReminder, registrationResult } from "../reminders/manage-reminders";
import { executeTask } from "../tasks/manage-tasks";
import { type ToolResult, rejected } from "../tools/result";

import { reminderRows, taskRows } from "./inventory";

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
			return rejected(
				"担当者を特定できません。LINEの確定済みの呼び名か、本人連携済みなら「自分」を指定してください。",
				"unresolved",
			);
		return executeTask(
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
		const occurrence =
			task &&
			taskAt(task, now).occurrences.find(
				(o) => o.speaker === actor && formatJst(o.dueAt) === command.due,
			);
		if (!occurrence) return rejected("その期限にあなたの担当分はありません。", "unresolved");
		return executeTask(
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
	return executeTask(tasks, group, event, { op: command.op, id }, actor, [], now, version);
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
	return registrationResult(result);
}

export async function manageSchedule(...args: Parameters<typeof executeSchedule>) {
	return (await executeSchedule(...args)).text;
}
export async function executeSchedule(
	ctx: ScheduleContext,
	command: ScheduleCommand,
): Promise<ToolResult> {
	const { group, now, tasks, reminders } = ctx;
	switch (command.type) {
		case "tasks": {
			const { rows, version } = await taskRows(tasks, group, now);
			const lines = rows.map((row) => `ID: ${row.id}\n${row.details}`);
			return {
				ok: true,
				data: { version, rows },
				text: `version: ${version}（日本時間）\n${lines.join("\n\n") || "登録されたタスクはありません。"}`,
			};
		}
		case "reminders": {
			const rows = await reminderRows(reminders, group);
			return {
				ok: true,
				data: { rows },
				text:
					rows.map((r) => `ID: ${r.id} version: ${r.version}\n${r.details}`).join("\n\n") ||
					"登録されたリマインドはありません。",
			};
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
			return executeReminder(
				reminders,
				group,
				ctx.channel === "line" ? command.key : `mcp:reminder:${command.key}`,
				action,
				now,
			);
		}
	}
}
