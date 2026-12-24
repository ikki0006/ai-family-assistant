import { eventTime } from "../../domain/reminders/event-time";
import { describeRecurrence } from "../../domain/reminders/recurrence";
import type { ReminderRepository } from "../ports/reminder-repository";

// Neither LINE identifiers nor internal event keys belong in the browser.
export async function listFamilyReminders(
	repo: Pick<ReminderRepository, "list">,
	group: string,
	recurringOnly = false,
) {
	const rows = await repo.list(group, recurringOnly);
	return rows.flatMap((r) => {
		if (r.status === "deleted") return [];
		return [
			{
				title: r.title,
				status: r.status,
				notificationAt: r.next_at,
				eventAt: eventTime(r),
				recurring: r.kind !== "once",
				recurrence: describeRecurrence(r),
			},
		];
	});
}
