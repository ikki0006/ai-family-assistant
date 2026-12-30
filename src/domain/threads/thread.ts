export const rawLifetime = 30 * 86400000;
export const archiveAfter = 14 * 86400000;
export const threadLifetime = 180 * 86400000;

export type OpenStatus = "active" | "waiting" | "resolved";
export type ConversationThread = {
	id: string;
	title: string;
	summary: string;
	status: OpenStatus | "archived";
	created_at: number;
	last_message_at: number;
	summarized_through: number;
	version: number;
};

export function keywords(text: string) {
	const words =
		text
			.normalize("NFKC")
			.toLowerCase()
			.match(/[\p{L}\p{N}]+/gu) ?? [];
	const terms = new Set<string>();
	for (const word of words) {
		for (let i = 0; i < word.length - 1 && terms.size < 32; i++) terms.add(word.slice(i, i + 2));
	}
	return [...terms];
}

export type NextAction = {
	source: string;
	action: string;
	owner: string | null;
	revisitAt: number | null;
	revisionTitle?: string | null;
};
export type OpenAction = NextAction & { thread: string; version: number; at: number };
