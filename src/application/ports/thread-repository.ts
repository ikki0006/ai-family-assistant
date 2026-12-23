import type { ConversationThread } from "../../domain/threads/thread";
export type HistoryFilter = {
	query: string;
	thread?: string;
	from?: number;
	to?: number;
	speaker?: string;
	limit: number;
};
export type HistoryEntry = { role: string; text: string; at: number; speaker: string };
export interface ThreadRepository {
	threads: {
		list(query: string, limit: number, offset?: number): ConversationThread[];
		byPrefix(key: string): ConversationThread | undefined;
		get(id: string): ConversationThread | undefined;
	};
	search(filter: HistoryFilter, before: number): Promise<HistoryEntry[]>;
}
