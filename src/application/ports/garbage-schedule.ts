export interface CollectionRule {
	label: string;
	weekday: number;
	weeks?: number[];
}
export interface CollectionMove {
	label: string;
	includes: string[];
	from: string;
	to: string;
}
export interface GarbageSchedule {
	moves?: CollectionMove[];
	pauses?: import("../../domain/reminders/period").Period[];
	closure?: import("../../domain/reminders/period").Period;
	automatic?: boolean;
	validFrom: string;
	validThrough: string;
	rules: CollectionRule[];
	// A date overrides ALL normal rules. [] explicitly means no collection.
	overrides: Record<string, string[]>;
}
export interface GarbageScheduleStore {
	load(): Promise<GarbageSchedule | null>;
}
export interface ReminderLedger {
	wasSent(key: string): Promise<boolean>;
	markSent(key: string, sentAt: number): Promise<boolean>;
	release(key: string, sentAt: number): Promise<void>;
}
