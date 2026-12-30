import { eventTime } from "../../domain/reminders/event-time";
import type { Reminder } from "../../domain/reminders/recurrence";
import { describeRecurrence, formatJst } from "../../domain/reminders/recurrence";
import type { GarbageSchedule } from "../ports/garbage-schedule";
import { collectionDays } from "../reminder/garbage-reminder";
import { contextSize } from "./build-context";

function eventContext(r: Reminder) {
	const start = eventTime(r);
	return start === null ? {} : { eventAt: formatJst(start) };
}

export function scheduleContext(
	reminders: Reminder[],
	garbage: GarbageSchedule | null,
	question: string,
	now: number,
) {
	const today = formatJst(now).slice(0, 10);
	const terms = Array.from(question)
		.slice(0, -1)
		.map((c, i) => c + Array.from(question)[i + 1]);
	const score = (title: string) => terms.filter((t) => title.includes(t)).length;
	const result: ScheduleData = {
		available: true,
		garbage: garbage ? { ...garbage, overrides: {} } : null,
		reminders: [],
		truncated: false,
	};
	// Keep collection rules ahead of optional dates and reminders. Never silently truncate.
	if (contextSize(JSON.stringify(result)) > 2200)
		return { available: true, truncated: true, garbage: null, reminders: [] };
	includeCollection(result, garbage, today, now);
	for (const r of [...reminders]
		.filter((r) => r.status !== "deleted")
		.sort(
			(a, b) =>
				Number(a.status === "done") - Number(b.status === "done") ||
				score(b.title) - score(a.title) ||
				(a.status === "done" ? b.next_at - a.next_at : a.next_at - b.next_at),
		)) {
		result.reminders.push({
			...eventContext(r),
			title: r.title,
			recurrence: describeRecurrence(r),
			next: formatJst(r.next_at),
			status: r.status,
		});
		if (contextSize(JSON.stringify(result)) > 2200) {
			result.reminders.pop();
			result.truncated = true;
		}
	}
	return result;
}

type ScheduleData = {
	available: boolean;
	collectionDays?: ReturnType<typeof collectionDays>["days"] | undefined;
	garbage: GarbageSchedule | null;
	reminders: {
		title: string;
		recurrence: string;
		next: string;
		eventAt?: string;
		status: string;
	}[];
	truncated: boolean;
};
function includeCollection(
	result: ScheduleData,
	garbage: GarbageSchedule | null,
	today: string,
	now: number,
) {
	if (!garbage || !result.garbage) return;

	result.collectionDays = collectionDays(garbage, now).days;
	while (result.collectionDays.length && contextSize(JSON.stringify(result)) > 2200) {
		result.collectionDays.pop();
		result.truncated = true;
	}
	if (!result.collectionDays.length) result.collectionDays = undefined;
	for (const [date, labels] of Object.entries(garbage.overrides).sort()) {
		if (date < today) continue;
		result.garbage.overrides[date] = labels;
		if (contextSize(JSON.stringify(result)) > 2200) {
			delete result.garbage.overrides[date];
			result.truncated = true;
		}
	}
}
