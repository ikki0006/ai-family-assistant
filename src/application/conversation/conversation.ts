import type { ImageContent } from "../ports/image-content";
export const priorTurns = 20;
export const conversationBudgetBytes = 32_000;
export interface ConversationMessage {
	id: string;
	role: "user" | "assistant";
	text: string;
	speaker: string;
	occurredAt: number;
	day: string;
}
export interface GenerationInput {
	system: string;
	messages: {
		role: "user" | "assistant";
		content: string;
		image?: ImageContent | { mimeType: "application/pdf"; data: string };
	}[];
}
export interface MemoryReference {
	messageId: string;
	epoch: number;
}
export interface ConversationSnapshot {
	// Context only. Never used to authorize a change or an external query.
	recent?: ConversationMessage[];
	threadSummary?: string;
	continuation?: {
		goal: string;
		basis?: string | null;
		source?: string | null;
		request: string;
		purpose: string;
		gap: string | null;
		month: string | null;
	};
	revision: number;
	epoch: number;
	messages: ConversationMessage[];
}

export interface MemoryBatch {
	summaryOnly?: boolean;
	thread?: string;
	messages: ConversationMessage[];
	previousSummary: string;
	previousAction?: import("../../domain/threads/thread").NextAction;
	day: string;
	revision: number;
	epoch: number;
}

export type ConversationMode = "respond" | "observe" | "suggest" | "read";
export type TurnExpectation = {
	source: string;
	expected: import("../../domain/proactive/turn-review").Area | "once" | "other" | "uncertain";
};
