import type { ListAction } from "./family-lists";
import type { ScheduleCommand } from "./schedule-command";
import type { Destination, SpaceChange } from "./spaces";
export type MemoryRemoval = {
	id: string;
	source: string;
	updatedAt: number;
	text: string;
	personal: boolean;
};
export type ConfirmedChange =
	| import("./memory-rule").RuleApproval
	| { type: "memory"; source: string; text: string }
	| import("./briefings").PreferenceChange
	| import("./calendar-accounts").CalendarApproval
	| {
			type: "schedule";
			command: Extract<ScheduleCommand, { key: string }>;
	  }
	| { type: "item"; collection: ListAction; version: number };
export type ResearchAction =
	| {
			retry?: { id: string; version: number };
			proactive?: boolean;
			plan: import("../../domain/jobs/research").ResearchPlan;
			source: string;
	  }
	| { cancel: string; version: number };
export type FinanceButton = {
	kind: "finance";
	ticket: string;
	action: "save" | "complete" | "cancel" | "detail" | "skip";
};
export type ReplyChoice =
	| FinanceButton
	| { kind: "briefing"; slot: string; reaction: import("../../domain/proactive/schedule").Reaction }
	| { kind: "job_answer"; round?: number | undefined; id: string; index: number; choice: number }
	| {
			kind: "research";
			request: ResearchAction;
			approve: boolean;
			destination?: Destination;
			filed?: string;
	  }
	| { kind: "space"; change: SpaceChange; stamp: number; approve: boolean }
	| { kind: "revision"; request: Extract<ResearchAction, { plan: unknown }> }
	| { kind: "destinations"; request: Extract<ResearchAction, { plan: unknown }>; offset: number }
	| { kind: "delete_thread"; stamp?: number; id: string; version: number; approve: boolean }
	| { kind: "change"; change: ConfirmedChange; approve: boolean }
	| {
			kind: "erase";
			stamp?: number;
			memory?: MemoryRemoval;
			text: string;
			approve: boolean;
			personal: boolean;
	  }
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
