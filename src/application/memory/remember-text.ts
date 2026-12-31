import type { ConversationStore } from "../ports/conversation-store";
import type { LongTermMemory } from "../ports/long-term-memory";
export async function rememberText(
	store: Pick<ConversationStore, "append">,
	incoming: {
		text?: string;
		speaker?: string;
		eventId: string;
		messageId: string;
		occurredAt: number;
	},
	text: string,
	group: string,
	now: number,
	repo: LongTermMemory,
): Promise<string | null> {
	if (text.length > 300) return "覚える内容は300文字以内で指定してください。";
	return saveFact(
		repo,
		group,
		now,
		incoming.speaker ?? "unknown",
		incoming.messageId,
		text,
		async () => {
			const ref = await store.append(
				{
					id: incoming.messageId,
					role: "user",
					speaker: incoming.speaker ?? "unknown",
					text: incoming.text ?? text,
					occurredAt: incoming.occurredAt,
					day: new Date(incoming.occurredAt + 9 * 3600000).toISOString().slice(0, 10),
				},
				incoming.eventId,
				now,
			);
			return ref?.messageId === incoming.messageId;
		},
	);
}
export async function saveFact(
	repo: LongTermMemory,
	group: string,
	now: number,
	subject: string,
	source: string,
	text: string,
	valid: () => Promise<boolean> | boolean,
) {
	const existing = await repo.list(group, now);
	if (
		existing.some(
			(f) =>
				f.subject === subject && f.text.trim() === text.trim() && f.key.startsWith("explicit:"),
		)
	)
		return "すでに覚えています。";
	if (existing.length >= 200) return "長期記憶は200件までです。不要な記憶を削除してください。";
	if (!(await valid())) return null;
	await repo.apply(
		group,
		[
			{
				subject,
				key: `explicit:${source}`,
				text,
				sourceIds: [source],
				expiresAt: null,
			},
		],
		[],
		now,
	);
	return `覚えました。\n${text}`;
}
