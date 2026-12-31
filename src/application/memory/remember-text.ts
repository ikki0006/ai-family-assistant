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
	const existing = await repo.list(group, now);
	if (
		existing.some(
			(f) =>
				f.subject === incoming.speaker &&
				f.text.trim() === text.trim() &&
				f.key.startsWith("explicit:"),
		)
	)
		return "すでに覚えています。";
	if (existing.length >= 200) return "長期記憶は200件までです。不要な記憶を削除してください。";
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
	if (!ref) return null;
	await repo.apply(
		group,
		[
			{
				subject: incoming.speaker ?? "unknown",
				key: `explicit:${incoming.messageId}`,
				text,
				sourceIds: [incoming.messageId],
				expiresAt: null,
			},
		],
		[],
		now,
	);
	return `覚えました。\n${text}`;
}
