import type { GarbageSchedule } from "../../domain/reminders/collection";

export const CALENDAR_URL = "https://www.city.nerima.tokyo.jp/kurashi/gomi/wakekata/ichiran/";

export interface GarbageScheduleStore {
	load(): Promise<GarbageSchedule | null>;
}
export interface ReminderLedger {
	wasSent(key: string): Promise<boolean>;
	markSent(key: string, sentAt: number): Promise<boolean>;
	release(key: string, sentAt: number): Promise<void>;
}
