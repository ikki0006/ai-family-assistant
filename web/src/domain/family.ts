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
export type SpaceOverview = {
	active: { ref: string; goal: string; next: number | null; pending: number }[];
	events: {
		title: string;
		at: number;
		outcome: "created" | "reported" | "quiet" | "retry" | "failed";
		run: string | null;
		key: string | null;
		version: number | null;
		revision: string | null;
	}[];
};
export type SpaceLink = { ref: string; title: string };
export type Edition = { ref: string; goal: string; checked: number | null; version: number };
export type SpacePage = {
	overview?: SpaceOverview | undefined;
	jobs?: Research[] | undefined;
	topics?: Topic[] | undefined;
	items: (SpaceLink & { count: number; pending: number })[];
	selected?: undefined | SpaceLink;
	pending?: undefined | { ref: string; goal: string }[];
	documents: {
		space?: string | null | undefined;
		key: string;
		title: string;
		version: number;
		checked: number | null;
	}[];
	more: boolean;
};
export interface Research {
	published?: undefined | { key: string; version: number; ref: string };
	topic?: undefined | string;
	ref?: undefined | string;
	edition?: undefined | Edition;
	space?: undefined | SpaceLink;
	events?:
		| undefined
		| (Research["history"][number] & {
				body: string | null;
				published?: undefined | { key: string; version: number; ref: string };
		  })[];
	goal: string;
	document?: undefined | { key: string; version: number; markdown: string };
	origin?: "family" | "assistant" | "recurring";
	progress?:
		| undefined
		| { steps: string[]; done: number; incomplete?: boolean; stopReason?: string };
	status: "waiting" | "scheduled" | "running" | "completed" | "cancelled" | "failed";
	next: number | null;
	remaining: number;
	checked: number | null;
	last: string;
	history: { at: number; outcome: "reported" | "quiet" | "retry" | "failed" }[];
}
export interface Sections {
	jobs: Research[];
	spaces: SpacePage;
	topics: TopicPage;
	reminders: Reminder[];
	recurring: Reminder[];
	tasks: Task[];
	lists: SharedList[];
	collections: CollectionCalendar | null;
}
export type Section = keyof Sections;
export type PageData = {
	[K in Section]: Pick<Sections, K> & {
		more?: undefined | boolean;
		versions?: undefined | Edition[];
		previous?: string | undefined;
		latest?: undefined | number;
	};
}[Section];
export type Topic = { ref: string; title: string; updated: number; count: number };
export type TopicPage = {
	items: Topic[];
	selected?: undefined | (Topic & { summary: string });
	messages: { role: "user" | "assistant"; text: string; at: number }[];
	jobs: {
		ref: string;
		goal: string;
		document: string | null;
		space: string | null;
		spaceRef: string | null;
	}[];
	more: boolean;
};
