import type { ImageContent } from "../ports/image-content";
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
	messages: { role: "user" | "assistant"; content: string; image?: ImageContent }[];
}
export interface MemoryReference {
	messageId: string;
	epoch: number;
}
export interface ConversationSnapshot {
	threadSummary?: string;
	revision: number;
	epoch: number;
	messages: ConversationMessage[];
	summaries: { day: string; text: string; through: number }[];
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
export type ReminderExpectation = { source: string; expected: "once" | "other" | "uncertain" };
