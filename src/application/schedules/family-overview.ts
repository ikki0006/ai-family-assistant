import { describeRecurrence } from "../../domain/reminders/recurrence";
import { taskAt } from "../../domain/tasks/task";
import type { FamilyLists } from "../ports/family-lists";
import type { FamilyTasks } from "../ports/family-tasks";
import type { GarbageScheduleStore } from "../ports/garbage-schedule";
import { REMINDER_HOURS_JST, collectionDays } from "../reminder/garbage-reminder";

export async function familyLists(repo: Pick<FamilyLists, "load">, group: string) {
	const { lists } = await repo.load(group);
	return lists.map(({ name, items }) => ({
		name,
		items: items.map(({ text, note }) => ({ text, note })),
	}));
}

export async function familyTasks(repo: Pick<FamilyTasks, "load">, group: string, now: number) {
	const { tasks } = await repo.load(group);
	return tasks.map((source) => {
		// Preview the same due periods as the delivery job without saving its state.
		const task = taskAt(source, now);
		const members = task.members.map(({ speaker, name }) => {
			const open = task.occurrences.filter((o) => o.speaker === speaker && o.doneAt === null);
			return {
				name,
				pending: open.filter((o) => o.dueAt <= now).length,
				dueAt: open[0]?.dueAt ?? task.nextAt,
			};
		});
		return {
			title: task.title,
			status: task.status,
			recurrence: describeRecurrence(task.schedule),
			members,
		};
	});
}

export async function familyCollections(store: GarbageScheduleStore, now: number) {
	const schedule = await store.load();
	if (!schedule) return null;
	const { today, days } = collectionDays(schedule, now);
	const { validFrom, validThrough, rules } = schedule;
	return { today, validFrom, validThrough, rules, days, hours: REMINDER_HOURS_JST };
}
