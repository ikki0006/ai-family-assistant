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
export type BriefingStats = {
	review: ReminderReviewStats | null;
	scheduled: number;
	extra: number;
	proposals: number;
	helpful: number;
	later: number;
	dismiss: number;
	skipped: number;
	declined: number;
	failed: number;
	uncertain: number;
};
export interface BriefingApi {
	read(): Promise<{ settings: Preferences; stats: BriefingStats | null }>;
	save(settings: Preferences): Promise<"ok" | "conflict">;
}
