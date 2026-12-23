import type { ListAction } from "./family-lists";
import type { ScheduleCommand } from "./schedule-command";
export type ConfirmedChange =
	| {
			type: "schedule";
			command: Extract<
				ScheduleCommand,
				{ type: "change_task" | "change_reminder" | "update_reminder" }
			>;
	  }
	| { type: "item"; collection: ListAction; version: number };
export type ReplyChoice =
	| { kind: "delete_thread"; id: string; version: number; approve: boolean }
	| { kind: "change"; change: ConfirmedChange; approve: boolean }
	| { kind: "erase"; text: string; approve: boolean; personal: boolean }
	| { kind: "dismiss"; anchor: string }
	| { kind: "task_complete"; taskId: string; occurrenceId: string; owner: string }
	| { kind: "conversation"; text: string; question: string; anchor?: string }
	| { kind: "collection_delete"; listId: string; version: number; approve: boolean }
	| { kind: "improvement"; id: string; version: number; approve: boolean };

export interface QuickReply {
	label: string;
	data: string;
	displayText: string;
}
