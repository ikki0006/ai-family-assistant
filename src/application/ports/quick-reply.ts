import type { ListAction } from "./family-lists";
import type { ScheduleCommand } from "./schedule-command";
export type ConfirmedChange =
	| {
			type: "schedule";
			command: Extract<ScheduleCommand, { key: string }>;
	  }
	| { type: "item"; collection: ListAction; version: number };
export type ResearchAction =
	| { proactive?: boolean; plan: import("../../domain/jobs/research").ResearchPlan; source: string }
	| { cancel: string; version: number };
export type ReplyChoice =
	| { kind: "job_answer"; id: string; index: number; choice: number }
	| { kind: "research"; request: ResearchAction; approve: boolean }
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
	presentation?: "improvement";
}
