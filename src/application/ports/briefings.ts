import type { Preferences, Slot } from "../../domain/proactive/schedule";
export interface BriefingSettings {
	load(): Promise<Preferences>;
	save(settings: Preferences): Promise<boolean>;
}
export interface DeliveryLog {
	available(slot: Slot, p: Preferences, now: number): boolean;
	reserve(slot: Slot, now: number, candidate?: string): boolean;
	sent(slot: Slot): void;
	skip(slot: Slot, now: number): void;
}

export type BriefingPanel = BriefingSettings & {
	stats(): Promise<import("../../domain/proactive/schedule").BriefingStats | null>;
};
