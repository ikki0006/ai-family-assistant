import type { Reminder } from "./reminder";

export interface Task {
	title: string;
	status: "active" | "paused";
	recurrence: string;
	members: { name: string; pending: number; dueAt: number | null }[];
}
export interface SharedList {
	name: string;
	items: { text: string; note: string }[];
}
export interface CollectionCalendar {
	today: string;
	validFrom: string;
	validThrough: string;
	hours: { evening: number; morning: number };
	rules: { label: string; weekday: number; weeks?: number[] | undefined }[];
	days: { date: string; labels: string[]; unconfirmed: boolean }[];
}
export interface Research {
	goal: string;
	document?: undefined | { key: string; version: number; markdown: string };
	progress?: undefined | { steps: string[]; done: number };
	status: "waiting" | "scheduled" | "running" | "completed" | "cancelled" | "failed";
	next: number | null;
	remaining: number;
	checked: number | null;
	last: string;
	history: { at: number; outcome: "reported" | "quiet" | "retry" | "failed" }[];
}
export interface Sections {
	jobs: Research[];
	reminders: Reminder[];
	recurring: Reminder[];
	tasks: Task[];
	lists: SharedList[];
	collections: CollectionCalendar | null;
}
export type Section = keyof Sections;
export type PageData = { [K in Section]: Pick<Sections, K> }[Section];
