import { SignJWT, importPKCS8 } from "jose";
import { z } from "zod";
import type { CalendarEvent, FamilyCalendar } from "../../application/ports/family-calendar";
import { formatJst } from "../../domain/reminders/recurrence";

const tokenUrl = "https://oauth2.googleapis.com/token";
const account = z.object({ client_email: z.string().min(1), private_key: z.string().min(1) });
const time = z.union([
	z.object({ date: z.iso.date() }),
	z.object({ dateTime: z.iso.datetime({ offset: true }) }),
]);
const item = z.object({
	summary: z.string().optional(),
	start: time,
	end: time,
	visibility: z.string().optional(),
});
const page = z.object({ items: z.array(item).max(20), nextPageToken: z.string().optional() });

async function authorize(json: string, request: typeof fetch, signal: AbortSignal) {
	const { client_email, private_key } = account.parse(JSON.parse(json));
	const key = await importPKCS8(private_key, "RS256");
	const assertion = await new SignJWT({
		scope: "https://www.googleapis.com/auth/calendar.events.readonly",
	})
		.setProtectedHeader({ alg: "RS256" })
		.setIssuer(client_email)
		.setAudience(tokenUrl)
		.setIssuedAt()
		.setExpirationTime("5m")
		.sign(key);
	const response = await request(tokenUrl, {
		method: "POST",
		signal,
		redirect: "manual",
		body: new URLSearchParams({
			grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
			assertion,
		}),
	});
	if (!response.ok) throw Error("Calendar authorization failed");
	return z.object({ access_token: z.string().min(1) }).parse(await response.json()).access_token;
}

function event({ summary, visibility, start, end }: z.infer<typeof item>): CalendarEvent {
	const title =
		visibility === "private" || visibility === "confidential"
			? "非公開"
			: summary?.replace(/\s+/g, " ").trim().slice(0, 80) || "予定あり";
	if ("date" in start && "date" in end)
		return { title, start: start.date, endExclusive: end.date, allDay: true };
	if ("dateTime" in start && "dateTime" in end)
		return {
			title,
			start: formatJst(Date.parse(start.dateTime)),
			endExclusive: formatJst(Date.parse(end.dateTime)),
			allDay: false,
		};
	throw Error("Invalid calendar interval");
}

export function googleCalendar(
	json: string,
	calendarId: string,
	request: typeof fetch = fetch,
): FamilyCalendar {
	return {
		async list(start, endExclusive) {
			const signal = AbortSignal.timeout(8000);
			const token = await authorize(json, request, signal);
			const url = new URL(
				`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`,
			);
			url.search = new URLSearchParams({
				timeMin: `${start}T00:00:00+09:00`,
				timeMax: `${endExclusive}T00:00:00+09:00`,
				timeZone: "Asia/Tokyo",
				singleEvents: "true",
				orderBy: "startTime",
				maxResults: "20",
				fields: "nextPageToken,items(summary,visibility,start,end)",
			}).toString();
			const response = await request(url.toString(), {
				headers: { Authorization: `Bearer ${token}` },
				signal,
				redirect: "manual",
			});
			if (!response.ok) throw Error("Calendar read failed");
			const result = page.parse(await response.json());
			return { events: result.items.map(event), truncated: Boolean(result.nextPageToken) };
		},
	};
}
