export type Preferences = {
	version: number;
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
export interface BriefingApi {
	read(): Promise<{ settings: Preferences }>;
	save(settings: Preferences): Promise<"ok" | "conflict">;
}
