import type { Recurrence } from "../../domain/reminders/recurrence";
type Entry = {
	kind: Recurrence["kind"];
	title: string;
	at: string;
	interval: number;
	day?: number;
	month?: number;
};
type ReminderEntry = Entry & { eventAt?: string };
type Change = { id: string; version: number };
type Status = { op: "pause" | "resume" | "delete" };
export type ScheduleCommand =
	| { type: "tasks" | "reminders" }
	| ({ key: string } & (
			| { type: "create_task"; entry: Entry; names: string[] }
			| { type: "create_reminder"; entry: ReminderEntry }
			| ({ type: "update_reminder"; entry: ReminderEntry } & Change)
			| ({ type: "change_reminder" } & Change & Status)
			| ({ type: "change_task" } & Change & Status)
			| ({ type: "complete_task"; due: string } & Change)
	  ));
