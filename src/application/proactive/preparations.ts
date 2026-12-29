import type { Preferences, Slot } from "../../domain/proactive/schedule";
import type { CalendarEvent } from "../ports/family-calendar";
import { type Topic, upcoming } from "./suggest";

type Evidence = {
	observe(
		topic: Topic,
		id: string,
		moment: string,
	): { changed: boolean; sequence: number } | undefined;
	recent(thread: string): { goal: string; id: string }[];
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
export async function linkPreparations(
	topics: Topic[],
	events: CalendarEvent[],
	p: Preferences,
	slot: Slot,
	now: number,
	proof: Evidence,
) {
	if (!p.preparation || !p.conversations) return { topics, events, matched: undefined };
	const paired = new Set<CalendarEvent>();
	const linked = await Promise.all(
		topics.map(async (topic) => {
			if (topic.reminderAt) return topic;
			const found = events.filter((e) => matches(topic.action, e));
			const event = found[0];
			if (!event?.occurrence || found.length !== 1 || !upcoming(event, now, p, slot)) return topic;
			if (topics.filter((t) => matches(t.action, event)).length !== 1) return topic;
			paired.add(event);
			const moment = await proof.fingerprint(`${event.occurrence}:${event.start}`);
			const seen = proof.observe(topic, event.occurrence, moment);
			if (!seen) return topic;
			const jobs = proof.recent(topic.thread).filter((j) => matches(j.goal, event));
			const work = jobs.length === 1 ? jobs[0]?.id : undefined;
			return {
				...topic,
				preparation: {
					moment,
					occurrence: event.occurrence,
					start: event.start,
					...seen,
					...(work ? { work } : {}),
				},
			};
		}),
	);
	// Count slots, not possible pairs. Unrelated events and topics need not match.
	const comparable =
		topics.some((t) => !t.reminderAt) &&
		events.some((e) => e.occurrence && upcoming(e, now, p, slot));
	return {
		topics: linked,
		events: events.filter((e) => !paired.has(e)),
		matched: comparable ? linked.some((t) => !!t.preparation) : undefined,
	};
}
