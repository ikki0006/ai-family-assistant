import { type Reminder, type Status, calendar } from "../domain/reminder";

import type { PageData, Section } from "../domain/family";
export type LoadPage = (section: Section) => Promise<PageData>;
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
	const groups = new Map<string, { day: ReturnType<typeof calendar>; rows: Reminder[] }>();
	for (const row of selected) {
		const day = calendar(row.notificationAt, now);
		const group = groups.get(day.key) ?? { day, rows: [] };
		group.rows.push(row);
		groups.set(day.key, group);
	}
	return { counts, featured, groups: Array.from(groups.values()) };
}
