import { formatJst } from "../../domain/reminders/recurrence";
import type { FamilyTasks } from "../ports/family-tasks";
import type { ReminderRepository } from "../ports/reminder-repository";
import { describeReminder } from "../reminders/manage-reminders";
import { taskInventory } from "../tasks/manage-tasks";

export async function taskRows(repo: FamilyTasks, group: string, now: number) {
	const { tasks, version } = await repo.load(group);
	return {
		version,
		rows: tasks.map((t) => ({
			id: t.id,
			title: t.title,
			status: t.status,
			pending: t.occurrences
				.filter((o) => o.doneAt === null)
				.slice(0, 8)
				.map((o) => ({
					assignee: t.members.find((m) => m.speaker === o.speaker)?.name ?? "担当者",
					due: formatJst(o.dueAt),
				})),
			version,
			details: taskInventory({ version, tasks: [t] }, now),
		})),
	};
}
export async function reminderRows(repo: ReminderRepository, group: string) {
	return (await repo.list(group)).map((r) => ({
		id: r.id,
		title: r.title,
		status: r.status,
		kind: r.kind,
		next: r.status === "done" ? null : formatJst(r.next_at),
		version: r.version,
		details: describeReminder(r),
	}));
}
