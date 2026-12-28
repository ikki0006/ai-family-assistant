import { z } from "zod";
import type {
	CalendarChange,
	CalendarEntry,
	Source,
} from "../../application/ports/calendar-accounts";
import { formatJst } from "../../domain/reminders/recurrence";
import { api } from "./oauth";

const root = "https://www.googleapis.com/calendar/v3";
const endpoint = (s: Source) => `${root}/calendars/${encodeURIComponent(s.remote_id)}/events`;
const moment = z
	.object({ dateTime: z.iso.datetime({ offset: true }) })
	.or(z.object({ date: z.iso.date() }));
const record = z.object({
	id: z.string(),
	etag: z.string(),
	summary: z.string().optional(),
	visibility: z.string().optional(),
	recurringEventId: z.string().optional(),
	recurrence: z.array(z.string()).optional(),
	attendees: z.array(z.unknown()).optional(),
	attendeesOmitted: z.boolean().optional(),
	eventType: z.string().optional(),
	start: moment,
	end: moment,
});
function normalize(e: z.infer<typeof record>, editable: boolean): CalendarEntry {
	const hidden = ["private", "confidential"].includes(e.visibility ?? "");
	const title = hidden
		? "非公開"
		: e.summary?.replace(/\s+/gu, " ").trim().slice(0, 100) || "予定あり";
	if ("date" in e.start && "date" in e.end)
		return { title, start: e.start.date, endExclusive: e.end.date, allDay: true };
	if (!("dateTime" in e.start && "dateTime" in e.end)) throw Error("Invalid event");
	const edit =
		editable &&
		!hidden &&
		!e.recurringEventId &&
		!e.recurrence &&
		!e.attendees?.length &&
		!e.attendeesOmitted &&
		e.eventType === "default" &&
		e.summary &&
		e.summary === title;
	return {
		title,
		start: formatJst(Date.parse(e.start.dateTime)),
		endExclusive: formatJst(Date.parse(e.end.dateTime)),
		allDay: false,
		...(edit ? { event: e.id, etag: e.etag } : {}),
	};
}
async function busy(source: Source, token: string, timeMin: string, timeMax: string) {
	const id = source.remote_id;
	const result = await api(`${root}/freeBusy`, token, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ timeMin, timeMax, items: [{ id }] }),
	});
	const data = z.object({ calendars: z.record(z.string(), z.unknown()) }).parse(result);
	const { busy } = z
		.object({
			errors: z.array(z.unknown()).max(0).optional(),
			busy: z.array(
				z.object({
					start: z.iso.datetime({ offset: true }),
					end: z.iso.datetime({ offset: true }),
				}),
			),
		})
		.parse(data.calendars[id]);
	return {
		events: busy.slice(0, 20).map((e) => ({
			title: "予定あり",
			start: formatJst(Date.parse(e.start)),
			endExclusive: formatJst(Date.parse(e.end)),
			allDay: false,
		})),
		truncated: busy.length > 20,
	};
}

export async function personalEvents(
	source: Source,
	token: string,
	start: string,
	end: string,
	editable: boolean,
	identify?: (id: string) => Promise<string>,
) {
	const timeMin = `${start}T00:00:00+09:00`;
	const timeMax = `${end}T00:00:00+09:00`;
	if (!editable && source.sharing === "busy") return busy(source, token, timeMin, timeMax);
	if (source.sharing !== "details" || (editable && (!source.writable || source.editors === "none")))
		throw Error("Not shared");
	const query = new URLSearchParams({
		timeMin,
		timeMax,
		singleEvents: "true",
		orderBy: "startTime",
		timeZone: "Asia/Tokyo",
		maxResults: "20",
		fields:
			"nextPageToken,items(id,etag,visibility,summary,start,end,recurringEventId,recurrence,attendees(self),attendeesOmitted,eventType)",
	});
	const data = await api(`${endpoint(source)}?${query}`, token);
	const { items, nextPageToken } = z
		.object({ items: z.array(record).max(20), nextPageToken: z.string().optional() })
		.parse(data);
	const events = await Promise.all(
		items.map(async (e) => {
			const event = normalize(e, editable);
			return identify && !event.allDay && event.title !== "非公開" && event.title !== "予定あり"
				? { ...event, occurrence: await identify(e.id) }
				: event;
		}),
	);
	return { events, truncated: !!nextPageToken };
}
export async function writeEvent(
	source: Source,
	token: string,
	change: CalendarChange,
	recheck: () => Promise<void>,
) {
	if (
		!source.writable ||
		source.ref !== change.ref ||
		source.sharing !== "details" ||
		source.editors === "none" ||
		(change.remove && !change.event) ||
		!!change.event !== !!change.etag
	)
		throw Error("Read only");
	const url = endpoint(source);
	const headers = new Headers({ "Content-Type": "application/json" });
	const body = {
		summary: change.title,
		start: { dateTime: `${change.start}:00+09:00` },
		end: { dateTime: `${change.end}:00+09:00` },
	};
	if (change.event && change.etag) {
		if (!/^[a-zA-Z0-9_-]{1,1024}$/.test(change.event)) throw Error("Invalid event");
		const path = `${url}/${change.event}`;
		const current = record.parse(
			await api(
				`${path}?fields=id,etag,visibility,summary,start,end,recurringEventId,recurrence,attendees(self),attendeesOmitted,eventType`,
				token,
			),
		);
		if (!normalize(current, true).event || current.etag !== change.etag) throw Error("Stale event");
		headers.set("If-Match", current.etag);
		await recheck();
		if (change.remove) await api(path, token, { method: "DELETE", headers });
		else await api(path, token, { method: "PATCH", headers, body: JSON.stringify(body) });
	} else {
		await recheck();
		await api(url, token, { method: "POST", headers, body: JSON.stringify(body) });
	}
}
