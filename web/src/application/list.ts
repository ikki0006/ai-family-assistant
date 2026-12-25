import { type Reminder, type Status, calendar } from "../domain/reminder";

import type { PageData, Section, Task } from "../domain/family";
export type LoadPage = (section: Section, hash: string) => Promise<PageData>;
export class MissingItem extends Error {}
export class SignInRequired extends Error {}

export function listView(items: Reminder[], status: Status, search: string, now: number) {
	const counts = { active: 0, paused: 0, done: 0 };
	for (const item of items) counts[item.status]++;
	const term = search.trim().toLowerCase();
	const selected = items
		.filter((r) => r.status === status && r.title.toLowerCase().includes(term))
		.sort((a, b) =>
			status === "done" ? b.notificationAt - a.notificationAt : a.notificationAt - b.notificationAt,
		);
	const featured = status === "active" && !term ? selected.shift() : undefined;
	return { counts, featured, groups: groupDays(selected, now, (item) => item.notificationAt) };
}

export function groupDays<T>(items: T[], now: number, at: (item: T) => number) {
	const groups = new Map<string, { day: ReturnType<typeof calendar>; rows: T[] }>();
	for (const row of items) {
		const day = calendar(at(row), now);
		const group = groups.get(day.key) ?? { day, rows: [] };
		group.rows.push(row);
		groups.set(day.key, group);
	}
	return Array.from(groups.values());
}

export function taskView(tasks: Task[], now: number) {
	const completed: Task[] = [];
	const upcoming: (Task & { at: number })[] = [];
	for (const task of tasks) {
		const deadlines = new Map<number | null, Task["members"]>();
		for (const member of task.members) {
			const members = deadlines.get(member.dueAt) ?? [];
			members.push(member);
			deadlines.set(member.dueAt, members);
		}
		for (const [at, members] of deadlines) {
			if (at === null) completed.push({ ...task, members });
			else upcoming.push({ ...task, members, at });
		}
	}
	upcoming.sort((a, b) => a.at - b.at);
	return { completed, groups: groupDays(upcoming, now, (row) => row.at) };
}
