import type { Topic } from "../application/proactive/suggest";
import { formatJst } from "../domain/reminders/recurrence";
import { reviewTime } from "../domain/reminders/review";
import type { SessionConversationStore } from "../infrastructure/memory/session-conversation-store";
import { diagnostics } from "../infrastructure/observability/diagnostics";
import { reminderConflict } from "../infrastructure/persistence/d1/reminders";

export async function reminderReviews(
	store: SessionConversationStore,
	db: D1Database,
	group: string,
	now: number,
): Promise<Topic[] | null> {
	try {
		const rows = await store.missedReminders(now);
		const result: Topic[] = [];
		for (const { message, thread, id, at, event, version } of rows) {
			if (
				!message ||
				message.speaker === "unknown" ||
				!store.threads.jobs.topicAvailable(thread, now)
			)
				continue;
			const reminderAt = reviewTime(message.text, now);
			if (!reminderAt || (await reminderConflict(db, group, event, reminderAt))) continue;
			result.push({
				thread,
				source: id,
				at,
				version,
				owner: null,
				revisitAt: at,
				reminderAt,
				action: `${formatJst(reminderAt)}の単発通知について登録の要否を確認`,
			});
		}
		return result;
	} catch {
		diagnostics.failure("conversation_review_failed");
		return null;
	}
}
