import { afterEach, expect, it, vi } from "vitest";
import { proposeCalendarChange } from "../../src/application/calendars/changes";
import { combinedCalendar } from "../../src/application/calendars/combine";
import type { Source } from "../../src/application/ports/calendar-accounts";
import { personalEvents, writeEvent } from "../../src/infrastructure/google-calendar/personal";
import { parseLineCommand } from "../../src/presentation/tools/line-input";

const row: Source = {
	ref: "row",
	label: "fixture",
	sharing: "details",
	editors: "owner",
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
		personalEvents({ ...row, sharing: "off" }, "token", "2027-01-01", "2027-01-02", false),
	).rejects.toThrow();
	expect(request).not.toHaveBeenCalled();
	const shared = await personalEvents(row, "token", "2027-01-01", "2027-01-02", false);
	expect(shared.events).toEqual([
		{ title: "非公開", start: "2027-01-01 10:00", endExclusive: "2027-01-01 11:00", allDay: false },
	]);
	const personal = await personalEvents(row, "token", "2027-01-01", "2027-01-02", true);
	expect(personal.events[0]).toMatchObject({ title: "非公開" });
	expect(personal.events[0]).not.toHaveProperty("event");
	request.mockResolvedValueOnce(Response.json({ items: [{ ...event, visibility: "default" }] }));
	const editable = await personalEvents(row, "token", "2027-01-01", "2027-01-02", true);
	expect(editable.events[0]).toMatchObject({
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
		unavailable: ["other"],
	});
	await expect(combinedCalendar([failure]).list("a", "b")).rejects.toThrow();
});
it("checks the write grant, event type and version and uses conditional PATCH", async () => {
	const request = vi.fn();
	vi.stubGlobal("fetch", request);
	await expect(
		writeEvent({ ...row, writable: 0 }, "token", change, async () => {}),
	).rejects.toThrow();
	expect(request).not.toHaveBeenCalled();
	for (const modified of [
		{ visibility: "private" },
		{ etag: '"2"' },
		{ recurringEventId: "series" },
		{ recurrence: ["rule"] },
		{ attendees: [{ self: true }] },
	]) {
		request.mockResolvedValueOnce(Response.json({ ...event, visibility: "default", ...modified }));
		await expect(writeEvent(row, "token", change, async () => {})).rejects.toThrow();
	}
	request
		.mockResolvedValueOnce(Response.json({ ...event, visibility: "default" }))
		.mockResolvedValueOnce(Response.json({}));
	await writeEvent(row, "token", change, async () => {});
	expect(request).toHaveBeenCalledTimes(7);
	const patch = request.mock.lastCall?.[1];
	expect(patch.method).toBe("PATCH");
	expect(patch.headers.get("If-Match")).toBe(change.etag);
	expect(JSON.parse(patch.body).start.dateTime).toBe("2027-01-01T12:00:00+09:00");
});

it("does not accept model-supplied event identifiers, permissions or an ambiguous target", async () => {
	const args = { op: "delete", title: "打ち合わせ", start: "2027-01-01T12:00" };
	const name = "propose_calendar_change";
	for (const extra of [
		{ event: "remote" },
		{ etag: "etag" },
		{ editors: "family" },
		{ actor: "other" },
		{ approve: true },
		{ start: "2027-02-31T12:00" },
	])
		expect(() => parseLineCommand({ name, args: { ...args, ...extra } }, "event")).toThrow();
	const result = parseLineCommand({ name, args }, "event");
	if (result.kind !== "calendar") throw Error();
	const previous = {
		...args,
		start: "2027-01-01 12:00",
		endExclusive: "2027-01-01 13:00",
		allDay: false,
		event: "id",
		etag: '"1"',
	};
	const list = vi.fn().mockResolvedValue({ events: [previous, previous], truncated: false });
	const plan = (rows: Source[]) =>
		proposeCalendarChange("owner", "source", result.intent, rows, list, vi.fn());
	expect((await plan([row, row])).operation).toBeUndefined();
	expect(list).not.toHaveBeenCalled();
	expect((await plan([row])).operation).toBeUndefined();
	list.mockResolvedValueOnce({ events: [previous], truncated: true });
	expect((await plan([row])).operation).toBeUndefined();
});
