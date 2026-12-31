import { formatJst } from "../../core/jst";
import type { Preferences, Slot } from "../../domain/proactive/schedule";
import { type FamilyTask, taskAt } from "../../domain/tasks/task";
import type { CalendarEvent } from "../ports/family-calendar";
import { type ActionWindow, type Topic, upcoming } from "./suggest";

type Evidence = {
	observe(
		topic: Topic,
		id: string,
		moment: string,
	): { changed: boolean; sequence: number } | undefined;
	recent(
		thread: string,
		source: string,
	): { goal: string; id: string; source?: string | null; version?: number }[];
	fingerprint(value: string): Promise<string>;
};
// A shared date or a similar title alone is not an identity.
function matches(text: string, event: CalendarEvent) {
	const title = event.title.slice(event.title.indexOf("・") + 1);
	const days = text.match(/\d{4}-\d{2}-\d{2}/g);
	return (
		title.length >= 3 &&
		days?.length === 1 &&
		days[0] === event.start.slice(0, 10) &&
		text.includes(`「${title}」`)
	);
}
function refers(topic: Topic, event: CalendarEvent) {
	return topic.occurrenceRef
		? topic.occurrenceRef === event.occurrence
		: matches(topic.action, event);
}

// Leave the one responsible notification with the task, including after completion.
export function coveredByTask(topic: Topic, tasks: FamilyTask[], now: number) {
	if (topic.reminderAt || topic.revisionTitle) return false;
	const dates = topic.action.match(/\d{4}-\d{2}-\d{2}/g) ?? [];
	if (dates.length > 1 || topic.preparation?.currentTitle) return false;
	const origin = topic.sourceEvent && tasks.find((t) => t.id === `task:${topic.sourceEvent}`);
	const day =
		dates[0] ??
		(origin && origin.schedule.kind === "once"
			? formatJst(origin.schedule.at).slice(0, 10)
			: undefined);
	if (!day || (!origin && !topic.owner)) return false;
	const title = topic.action.replace(day, "").trim();
	const possible = origin
		? [origin]
		: tasks.filter((t) => t.title === title || t.title === topic.action);
	return uniqueTask(possible, topic.owner, day, now);
}
function uniqueTask(tasks: FamilyTask[], owner: string | null, day: string, now: number) {
	const end = Date.parse(`${day}T23:59:59+09:00`);
	if (!Number.isFinite(end) || Math.abs(end - now) > 31 * 86400000) return false;

	const hits = tasks
		.filter((t) => t.status === "active")
		.flatMap((t) =>
			taskAt(t, end).occurrences.filter(
				(o) =>
					formatJst(o.dueAt).startsWith(day) &&
					(!owner || o.speaker === owner) &&
					t.members.some((m) => m.speaker === o.speaker),
			),
		);
	return hits.length === 1;
}
async function attach(
	topic: Topic,
	event: CalendarEvent,
	id: string,
	proof: Evidence,
): Promise<Topic | undefined> {
	const moment = await proof.fingerprint(`${id}:${event.start}`);
	const seen = proof.observe(topic, id, moment);
	if (!seen) return;
	const recent = proof.recent(topic.thread, topic.source);
	const direct = recent.filter((j) => j.source === topic.source);
	const jobs = direct.length
		? direct
		: recent.length >= 5
			? []
			: recent.filter((j) => matches(j.goal, event));
	const work = jobs.length === 1 ? jobs[0] : undefined;
	return {
		...topic,
		preparation: {
			moment,
			occurrence: id,
			start: event.start,
			...seen,
			...(work
				? {
						work: work.id,
						...(work.version !== undefined ? { workVersion: work.version } : {}),
					}
				: {}),
			...(!matches(topic.action, event) ? { currentTitle: event.title } : {}),
		},
	};
}
export async function linkPreparations(
	topics: Topic[],
	events: CalendarEvent[],
	p: Preferences,
	slot: Slot,
	now: number,
	proof: Evidence,
	change?: ActionWindow,
) {
	if (!p.preparation || !p.conversations)
		return { topics: topics.filter((t) => !t.occurrenceRef), events, matched: undefined };
	const paired = new Set<CalendarEvent>();
	const results = await Promise.all(
		topics.map(async (topic) => {
			if (topic.reminderAt) return topic;
			const found = events.filter((e) => refers(topic, e));
			const event = found[0];
			if (!event?.occurrence || found.length !== 1 || !upcoming(event, now, p, slot, change))
				return topic.occurrenceRef ? undefined : topic;
			if (!topic.occurrenceRef && topics.filter((t) => refers(t, event)).length !== 1) return topic;
			paired.add(event);
			return attach(topic, event, event.occurrence, proof);
		}),
	);
	const linked: Topic[] = results.filter((t) => t !== undefined);
	// Count slots, not possible pairs. Unrelated events and topics need not match.
	const comparable =
		topics.some((t) => !t.reminderAt) &&
		events.some((e) => e.occurrence && upcoming(e, now, p, slot, change));
	return {
		topics: linked,
		events: events.filter((e) => !paired.has(e)),
		matched: comparable ? linked.some((t) => !!t.preparation) : undefined,
	};
}
