import { CompactEncrypt, base64url } from "jose";
import { expect, it, vi } from "vitest";
import { calendarAccessTool, calendarTool } from "../../src/application/agent/calendar";
import type { Source } from "../../src/application/ports/calendar-accounts";
import type { FamilyCalendar } from "../../src/application/ports/family-calendar";
import { accessToken } from "../../src/infrastructure/google-calendar/oauth";
import { personalEvents } from "../../src/infrastructure/google-calendar/personal";

const now = Date.parse("2026-12-31T15:00:00Z");
async function week(calendar: FamilyCalendar) {
	const tool = calendarTool(
		calendar,
		{ list: async () => [] },
		"group",
		"今週の予定",
		now,
		vi.fn(),
	);
	return JSON.parse(await tool.read({ start: "2027-01-01", days: 7 })).google.schedule as string;
}
it("uses a signed read-only assertion and only the configured calendar across JST midnight", async () => {
	const key = crypto.getRandomValues(new Uint8Array(32));
	const env = {
		GOOGLE_CALENDAR_CLIENT_ID: "test",
		GOOGLE_CALENDAR_CLIENT_SECRET: "secret",
		CALENDAR_TOKEN_KEY: base64url.encode(key),
	};
	const token = await new CompactEncrypt(new TextEncoder().encode("refresh"))
		.setProtectedHeader({ alg: "dir", enc: "A256GCM", kid: "account" })
		.encrypt(key);
	const source: Source = {
		ref: "test",
		label: "fixture",
		sharing: "details",
		editors: "none",
		version: 1,
		connection: "account",
		remote_id: "example#family",
		speaker: "test",
		name: "fixture",
		token,
		member: "test",
		writable: 0,
	};
	const request = vi
		.fn<typeof fetch>()
		.mockResolvedValueOnce(Response.json({ access_token: "fixture" }))
		.mockResolvedValueOnce(
			Response.json({
				items: [
					{
						id: "eventA",
						etag: "1",
						summary: "架空の合宿",
						start: { date: "2027-01-01" },
						end: { date: "2027-01-03" },
					},
					{
						id: "eventB",
						etag: "2",
						summary: "非表示タイトル",
						visibility: "private",
						start: { dateTime: "2026-12-31T16:00:00Z" },
						end: { dateTime: "2026-12-31T17:00:00Z" },
					},
				],
				nextPageToken: "more",
			}),
		);
	vi.stubGlobal("fetch", request);
	let result: string;
	try {
		await expect(accessToken(env, { ...source, connection: "other" })).rejects.toThrow(
			"Wrong account",
		);
		await expect(
			personalEvents(source, "fixture", "2027-01-01", "2027-01-08", true),
		).rejects.toThrow("Not shared");
		result = await week({
			list: async (a, b) => personalEvents(source, await accessToken(env, source), a, b, false),
		});
	} finally {
		vi.unstubAllGlobals();
	}
	expect(request).toHaveBeenCalledTimes(2);
	const [auth, events] = request.mock.calls;
	expect(auth?.[1]?.redirect).toBe("manual");
	expect(events?.[1]?.redirect).toBe("manual");
	expect(auth?.[0]).toBe("https://oauth2.googleapis.com/token");
	const params = new URLSearchParams(String(auth?.[1]?.body));
	expect(params.get("grant_type")).toBe("refresh_token");
	expect(params.get("refresh_token")).toBe("refresh");
	const url = new URL(String(events?.[0]));
	expect(url.pathname).toBe("/calendar/v3/calendars/example%23family/events");
	expect(url.searchParams.get("timeMin")).toBe("2027-01-01T00:00:00+09:00");
	expect(url.searchParams.get("timeMax")).toBe("2027-01-08T00:00:00+09:00");
	expect(url.searchParams.get("singleEvents")).toBe("true");
	expect(new Headers(events?.[1]?.headers).get("Authorization")).toBe("Bearer fixture");
	expect(result).toContain("2027-01-01〜2027-01-02 終日");
	expect(result).toContain("2027-01-01 01:00〜02:00");
	expect(result).not.toContain("非表示タイトル");
	expect(result).toContain("続き");
});
it("rejects unexpected input before reading, keeps reminders when Google fails and distinguishes an empty week", async () => {
	const list = vi.fn().mockRejectedValue(Error("sensitive"));
	const tool = calendarTool({ list }, { list: async () => [] }, "group", "予定は？", now, vi.fn());
	expect(tool.answerOnly).toBe(true);
	for (const args of [
		{ start: "2027-02-29", days: 1 },
		{ start: "2027-01-01", days: 32 },
		{ start: "2027-01-01", days: 1, id: "other" },
	])
		await expect(tool.read(args)).rejects.toThrow();
	expect(list).not.toHaveBeenCalled();
	expect(JSON.parse(await tool.read({ start: "2027-01-01", days: 1 }))).toMatchObject({
		google: { unavailable: true },
		notifications: { available: true },
	});
	expect(await calendarAccessTool({ list }, now, vi.fn()).read()).toContain("取得できません");
	expect(await week({ list: async () => ({ events: [], truncated: false }) })).toContain(
		"予定はありません",
	);
});
it("retains the overflow notice without splitting a title at the LINE response limit", async () => {
	const events = Array.from({ length: 20 }, () => ({
		title: "架".repeat(80),
		start: "2027-01-01 12:00",
		endExclusive: "2027-01-01 13:00",
		allDay: false,
	}));
	const text = await week({ list: async () => ({ events, truncated: false }) });
	expect(text.length).toBeLessThanOrEqual(2000);
	expect(text).toContain("続き");
});

it("checks actual access without revealing whether the calendar contains appointments", async () => {
	const list = vi
		.fn()
		.mockResolvedValueOnce({ events: [], truncated: false })
		.mockResolvedValueOnce({ events: [{ title: "fixture" }], truncated: false });
	const tool = calendarAccessTool({ list }, now, vi.fn());
	const empty = await tool.read();
	expect(empty).toContain("確認できました");
	expect(await tool.read()).toBe(empty);
	expect(list).toHaveBeenCalledWith("2027-01-01", "2027-01-02");
	expect(list).toHaveBeenCalledTimes(2);
});

it.each(["明日の予定", "1月2日の予定", "2027-01-02の予定"])(
	"rejects a range missing the requested day (%s)",
	async (question) => {
		const list = vi.fn().mockResolvedValue({ events: [], truncated: false });
		const tool = calendarTool({ list }, { list: async () => [] }, "group", question, now, vi.fn());
		expect(tool.unavailable?.(await tool.read({ start: "2027-01-01", days: 1 }))).toBe(true);
		expect(list).not.toHaveBeenCalled();
		expect(tool.unavailable?.(await tool.read({ start: "2027-01-02", days: 1 }))).toBe(false);
	},
);

it("keeps the confirmed part of a calendar separate from members whose calendars failed", async () => {
	const list = vi.fn().mockResolvedValue({
		events: [
			{
				title: "架空の用事",
				start: "2027-01-01 09:00",
				endExclusive: "2027-01-01 10:00",
				allDay: false,
			},
		],
		unavailable: ["別の人"],
		truncated: true,
	});
	const tool = calendarTool(
		{ list },
		{ list: async () => [] },
		"group",
		"今日の予定",
		now,
		vi.fn(),
	);
	const output = await tool.read({ start: "2027-01-01", days: 1 });
	expect(tool.unavailable?.(output)).toBe(true);
	expect(tool.summary?.(output)).toContain("予定を取得できなかった人：別の人");
	expect(tool.summary?.(output)).toContain("09:00");
	expect(tool.summary?.(output)).not.toContain("予定はありません");
});
