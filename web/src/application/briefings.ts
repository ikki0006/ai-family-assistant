import type { Command, Payload } from "../domain/api";

export type Preferences = Payload["briefings"]["settings"];
export type BriefingStats = NonNullable<Payload["briefings"]["stats"]>;
export type ReminderReviewStats = NonNullable<BriefingStats["review"]>;
export type ReleaseComparison = NonNullable<BriefingStats["comparison"]>;
export type ReleaseStats = NonNullable<ReleaseComparison["current"]>;
export interface BriefingApi {
	memoryRules(): Promise<{ pauses: string[]; purposes: string[] }>;
	read(): Promise<Payload["briefings"]>;
	save(settings: Command["briefings"]): Promise<"ok" | "conflict">;
}
