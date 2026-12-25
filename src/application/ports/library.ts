import type { ResearchOverview, RunEvent } from "../../domain/jobs/overview";

export type LibraryQuery = {
	page: number;
	space?: string;
	run?: string;
	document?: string;
	version?: number;
	revision?: string;
};
export type SpaceLink = { ref: string; title: string };
export type Edition = {
	version: number;
	ref: string;
	checked: number | null;
	goal: string;
};
export type JobCard = ResearchOverview & {
	ref?: string;
	space?: SpaceLink;
	edition?: Edition;
	events?: (RunEvent & { body: string | null })[];
};
export interface JobPage {
	jobs: JobCard[];
	more?: boolean;
	versions?: Edition[];
	latest?: number;
}
export interface SpacePage {
	items: (SpaceLink & { count: number; pending: number })[];
	selected?: SpaceLink;
	documents: { key: string; title: string; version: number; checked: number | null }[];
	more: boolean;
}
