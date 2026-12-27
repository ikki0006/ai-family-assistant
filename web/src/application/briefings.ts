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
export type BriefingStats = {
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
