import type { CalendarEvent, FamilyCalendar } from "../ports/family-calendar";

export function combinedCalendar(
	calendars: { label: string; calendar: FamilyCalendar }[],
): FamilyCalendar {
	return {
		async list(start, end) {
			const results = await Promise.allSettled(
				calendars.map(async ({ label, calendar }) => {
					const page = await calendar.list(start, end);
					return {
						truncated: page.truncated,
						events: page.events.map((e) => ({ ...e, title: `${label}・${e.title}` })),
					};
				}),
			);
			const events: CalendarEvent[] = [];
			let truncated = false;
			if (results.every((r) => r.status === "rejected")) throw Error("Calendar unavailable");
			const unavailable = new Set<string>();
			for (const [i, r] of results.entries()) {
				if (r.status === "rejected") {
					const label = calendars[i]?.label;
					if (label) unavailable.add(label);
					truncated = true;
					continue;
				}
				events.push(...r.value.events);
				truncated ||= r.value.truncated;
			}
			events.sort((a, b) => a.start.localeCompare(b.start));
			return {
				events: events.slice(0, 40),
				truncated: truncated || events.length > 40,
				...(unavailable.size ? { unavailable: [...unavailable] } : {}),
			};
		},
	};
}
