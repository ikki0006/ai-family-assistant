import type { ResearchOverview, RunEvent } from "../../domain/jobs/overview";

export type LibraryQuery = {
	page: number;
	space?: string;
	run?: string;
	document?: string;
	version?: number;
	revision?: string;
	all?: boolean;
	section?: "jobs" | "topics" | "overview";
};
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
export type Edition = {
	version: number;
	ref: string;
	checked: number | null;
	goal: string;
};
export type JobCard = ResearchOverview & {
	origin?: "family" | "assistant" | "recurring";
	published?: undefined | { key: string; version: number; ref: string };
	topic?: string;
	ref?: string;
	space?: SpaceLink;
	edition?: Edition;
	events?: (RunEvent & {
		body: string | null;
		published?: undefined | { key: string; version: number; ref: string };
	})[];
};
export interface JobPage {
	jobs: JobCard[];
	more?: boolean;
	versions?: Edition[];
	previous?: string | undefined;
	latest?: number;
}
export interface SpacePage {
	overview?: SpaceOverview;
	jobs?: JobCard[];
	topics?: Topic[];
	items: (SpaceLink & { count: number; pending: number })[];
	selected?: SpaceLink;
	pending?: undefined | { ref: string; goal: string }[];
	documents: {
		space?: string | null;
		key: string;
		title: string;
		version: number;
		checked: number | null;
	}[];
	more: boolean;
}
export type Topic = { ref: string; title: string; updated: number; count: number };
export type TopicPage = {
	items: Topic[];
	selected?: undefined | (Topic & { summary: string });
	messages: { role: "user" | "assistant"; text: string; at: number; sources?: string[] }[];
	jobs: {
		ref: string;
		goal: string;
		document: string | null;
		space: string | null;
		spaceRef: string | null;
	}[];
	more: boolean;
};
export type TopicQuery = { page: number; topic?: string; related?: boolean };
