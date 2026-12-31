export type PublicSource = "district" | "collection" | "weather";
export type CheckState = {
	revision: number;
	scope: string;
	window: string;
	attempts: number;
	next: number;
	status: "active" | "failed" | "unpublished" | "ready" | "stale";
	evidence?: { revision?: number; checked: number; expires: number; value: unknown };
};
export interface PublicChecks {
	load(): Promise<CheckState | null>;
	replace(expected: number, next: CheckState): Promise<boolean>;
}
