import type { Preferences, Slot } from "../../domain/proactive/schedule";
export interface BriefingSettings {
	load(): Promise<Preferences>;
	save(settings: Preferences): Promise<boolean>;
}
export type Decision =
	| "selected"
	| "failed"
	| "declined"
	| "disabled"
	| "empty"
	| "calendarMissing"
	| "filtered"
	| "suppressed"
	| "unavailable"
	| "stale";
export type TopicDelivery = {
	thread?: string;
	occurrence?: string;
	changed?: boolean;
	moment?: string;
	newAction?: boolean;
};
export interface DeliveryLog {
	traceWeather?(slot: Slot, trace: import("../../domain/proactive/schedule").WeatherTrace): void;
	claimExtra?(slot: Slot, now: number): () => void;
	available(slot: Slot, p: Preferences, now: number): boolean;
	reserve(
		slot: Slot,
		now: number,
		candidate?: string,
		decision?: Decision,
		subject?: TopicDelivery,
		linked?: boolean,
	): boolean;
	sent(slot: Slot): void;
	skip(slot: Slot, now: number, decision?: Decision, linked?: boolean): void;
}

export type BriefingPanel = BriefingSettings & {
	memoryRules(): Promise<{ pauses: string[]; purposes: string[] }>;
	stats(): Promise<import("../../domain/proactive/schedule").BriefingStats | null>;
};

export type SettingsPatch = Partial<
	Pick<
		Preferences,
		| "morning"
		| "morningAt"
		| "evening"
		| "eveningAt"
		| "level"
		| "weather"
		| "municipality"
		| "district"
		| "station"
		| "walkMinutes"
		| "weatherLinked"
	>
>;
export type PreferenceChange = {
	type: "preferences";
	source: string;
	patch: SettingsPatch;
	version: number;
};
