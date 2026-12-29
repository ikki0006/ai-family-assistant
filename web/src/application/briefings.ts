export type Preferences = {
	version: number;
	assetReminder: boolean;
	morning: boolean;
	morningAt: string;
	evening: boolean;
	eveningAt: string;
	preparation: boolean;
	conversations: boolean;
	level: "quiet" | "standard" | "active";
	limit: number;
	quietFrom: string;
	quietTo: string;
};
export type ReminderReviewStats = {
	requests: number;
	missed: number;
	silent: number;
	plain: number;
	pending: number;
	uncertain: number;
	confirmations: number;
	helpful: number;
	later: number;
	dismiss: number;
	quoted: number;
	registered: number;
};
export type ReleaseStats = {
	release: string;
	evaluated: number;
	missed: number;
	pending: number;
	unknown: number;
	confirmations: number;
	dismissed: number;
	calls: number;
	priced: number;
	nanoUsd: number;
	unmetered: number;
};

export type ReleaseComparison = {
	active: string;
	minimum: number;
	current: ReleaseStats | null;
	previous: ReleaseStats | null;
	status: "waiting" | "changed" | "overlap" | "small" | "incomplete" | "comparable";
};
export type SecretaryReview = {
	completed: number;
	verified: number;
	replanned: number;
	incomplete: number;
	insufficient: number;
	malformed: number;
	disallowed: number;
	exhausted: number;
	failed: number;
	dismissed: number;
};
export type BriefingStats = {
	secretary: SecretaryReview | null;
	comparison: ReleaseComparison | null;
	review: ReminderReviewStats | null;
	scheduled: number;
	extra: number;
	proposals: number;
	helpful: number;
	later: number;
	dismiss: number;
	skipped: number;
	empty: number;
	calendarMissing: number;
	filtered: number;
	suppressed: number;
	unavailable: number;
	stale: number;
	matched: number;
	unmatched: number;
	declined: number;
	failed: number;
	uncertain: number;
};
export interface BriefingApi {
	read(): Promise<{ settings: Preferences; stats: BriefingStats | null }>;
	save(settings: Preferences): Promise<"ok" | "conflict">;
}
