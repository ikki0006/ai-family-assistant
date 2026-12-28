import type { Preferences, Slot } from "../../domain/proactive/schedule";
export interface BriefingSettings {
	load(): Promise<Preferences>;
	save(settings: Preferences): Promise<boolean>;
}
export type Decision = "selected" | "failed" | "declined" | "none";
export type TopicDelivery = {
	thread?: string;
	occurrence?: string;
	changed?: boolean;
	moment?: string;
};
export interface DeliveryLog {
	available(slot: Slot, p: Preferences, now: number): boolean;
	reserve(
		slot: Slot,
		now: number,
		candidate?: string,
		decision?: Decision,
		subject?: TopicDelivery,
	): boolean;
	sent(slot: Slot): void;
	skip(slot: Slot, now: number, decision?: Decision): void;
}

export type BriefingPanel = BriefingSettings & {
	stats(): Promise<import("../../domain/proactive/schedule").BriefingStats | null>;
};
