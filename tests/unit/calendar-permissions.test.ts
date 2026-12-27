import { afterEach, expect, it, vi } from "vitest";
import { combinedCalendar } from "../../src/application/calendars/combine";
import type { Source } from "../../src/application/ports/calendar-accounts";
import { personalEvents, writeEvent } from "../../src/infrastructure/google-calendar/personal";

const row: Source = {
	ref: "row",
	label: "fixture",
	sharing: "details",
	version: 1,
	connection: "account",
	remote_id: "cal#example",
	speaker: "owner",
	name: "fixture",
	token: "fixture",
	member: "fixture",
	writable: 1,
};
const event = {
	summary: "private fixture",
	visibility: "private",
	eventType: "default",
	id: "example",
	etag: '"1"',
	start: { dateTime: "2027-01-01T01:00:00Z" },
	end: { dateTime: "2027-01-01T02:00:00Z" },
};
const change = {
	title: "new",
	start: "2027-01-01T12:00",
	end: "2027-01-01T13:00",
	ref: "row",
	event: event.id,
	etag: event.etag,
};
afterEach(() => {
	vi.unstubAllGlobals();
});
it("blocks unshared calendars and hides private titles, credentials and external identifiers in LINE responses", async () => {
	const request = vi.fn().mockImplementation(async () => Response.json({ items: [event] }));
	vi.stubGlobal("fetch", request);
	await expect(
		personalEvents({ ...row, sharing: "private" }, "token", "2027-01-01", "2027-01-02", false),
	).rejects.toThrow();
	expect(request).not.toHaveBeenCalled();
	const shared = await personalEvents(row, "token", "2027-01-01", "2027-01-02", false);
	expect(shared.events).toEqual([
		{ title: "非公開", start: "2027-01-01 10:00", endExclusive: "2027-01-01 11:00", allDay: false },
	]);
	const personal = await personalEvents(row, "token", "2027-01-01", "2027-01-02", true);
	expect(personal.events[0]).toMatchObject({
		title: event.summary,
		event: "example",
		etag: event.etag,
	});
});
it("keeps partial outages distinct from an empty calendar", async () => {
	const failure = {
		label: "other",
		calendar: {
			list: async () => {
				throw Error("network");
			},
		},
	};
	const ok = {
		label: "member",
		calendar: { list: async () => ({ events: [], truncated: false }) },
	};
	expect(await combinedCalendar([failure, ok]).list("a", "b")).toEqual({
		events: [],
		truncated: true,
	});
	await expect(combinedCalendar([failure]).list("a", "b")).rejects.toThrow();
});
it("checks the write grant, event type and version and uses conditional PATCH", async () => {
	const request = vi.fn();
	vi.stubGlobal("fetch", request);
	await expect(writeEvent({ ...row, writable: 0 }, "token", change)).rejects.toThrow();
	expect(request).not.toHaveBeenCalled();
	for (const modified of [
		{ etag: '"2"' },
		{ recurringEventId: "series" },
		{ recurrence: ["rule"] },
		{ attendees: [{ self: true }] },
	]) {
		request.mockResolvedValueOnce(Response.json({ ...event, ...modified }));
		await expect(writeEvent(row, "token", change)).rejects.toThrow();
	}
	request.mockResolvedValueOnce(Response.json(event)).mockResolvedValueOnce(Response.json({}));
	await writeEvent(row, "token", change);
	expect(request).toHaveBeenCalledTimes(6);
	const patch = request.mock.lastCall?.[1];
	expect(patch.method).toBe("PATCH");
	expect(patch.headers.get("If-Match")).toBe(change.etag);
	expect(JSON.parse(patch.body).start.dateTime).toBe("2027-01-01T12:00:00+09:00");
});
