import { describeRecurrence, formatJst } from "../../domain/reminders/recurrence";
import { advanceTask } from "../../domain/tasks/task";
import type { FamilyLists } from "../ports/family-lists";
import type { FamilyTasks } from "../ports/family-tasks";
import type { GarbageScheduleStore } from "../ports/garbage-schedule";
import { REMINDER_HOURS_JST, collectionOn } from "../reminder/garbage-reminder";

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
		const task = { ...source, occurrences: [...source.occurrences] };
		advanceTask(task, now);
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
	const today = formatJst(now).slice(0, 10);
	const start = Date.parse(today);
	const days = [];
	for (let i = 0; i < 14; i++) {
		const target = new Date(start + i * 86400000);
		const entry = collectionOn(schedule, target);
		const date = target.toISOString().slice(0, 10);
		if (entry && (entry.labels.length || entry.unconfirmed || schedule.overrides[date])) {
			days.push({ date, ...entry });
		}
	}
	const { validFrom, validThrough, rules } = schedule;
	return { today, validFrom, validThrough, rules, days, hours: REMINDER_HOURS_JST };
}
