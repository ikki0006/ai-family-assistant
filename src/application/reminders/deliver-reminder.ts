import { eventLabel, eventTime } from "../../domain/reminders/event-time";
import { type Pause, onBreak } from "../../domain/reminders/period";
import { nextOccurrence } from "../../domain/reminders/recurrence";
import type { PushSender } from "../ports/push-sender";
import type { ReminderJob, ReminderRepository } from "../ports/reminder-repository";
export function reminderMessage(title: string, at: number | null, now: number): string {
	const text = title.trim().replace(/^🔔\s*/u, "");
	if (at === null) return `🔔 ${text}`;
	return `🔔 ${eventLabel(at, now)}からの予定です。\n${text}`;
}
export async function deliverReminder(
	repo: ReminderRepository,
	sender: PushSender,
	job: ReminderJob,
	allowedGroup: string,
	now: number,
	periods: Pause[] = [],
) {
	if (job.groupId !== allowedGroup) return;
	const r = await repo.get(allowedGroup, job.id);
	if (
		!r ||
		r.status !== "active" ||
		r.version !== job.version ||
		r.next_at !== job.at ||
		job.at > now
	)
		return;
	const key = `reminder:${allowedGroup}:${r.id}:${r.version}:${job.at}`;
	const next = nextOccurrence({ ...r, at: r.anchor_at }, now);
	// Bound retries below LINE's retry-key lifetime; skip stale occurrences after outages.
	if (!onBreak(r, periods) && now - job.at < 23 * 3600000 && !(await repo.wasSent(key)))
		await sender.push(allowedGroup, reminderMessage(r.title, eventTime(r), now), key);
	await repo.finish(r, key, now, next);
}
