import { exportPKCS8, generateKeyPair, jwtVerify } from "jose";
import { expect, it, vi } from "vitest";
import { calendarTool, calendarWeek } from "../../src/application/agent/calendar";
import { googleCalendar } from "../../src/infrastructure/google-calendar/client";

const now = Date.parse("2026-12-31T15:00:00Z");
it("uses a signed read-only assertion and only the configured calendar across JST midnight", async () => {
	const { privateKey, publicKey } = await generateKeyPair("RS256", { extractable: true });
	const email = "fixture@example.invalid";
	const json = JSON.stringify({
		client_email: email,
		private_key: await exportPKCS8(privateKey),
		token_uri: "https://example.invalid/",
	});
	const request = vi
		.fn<typeof fetch>()
		.mockResolvedValueOnce(Response.json({ access_token: "fixture" }))
		.mockResolvedValueOnce(
			Response.json({
				items: [
					{ summary: "架空の合宿", start: { date: "2027-01-01" }, end: { date: "2027-01-03" } },
					{
						summary: "非表示タイトル",
						visibility: "private",
						start: { dateTime: "2026-12-31T16:00:00Z" },
						end: { dateTime: "2026-12-31T17:00:00Z" },
					},
				],
				nextPageToken: "more",
			}),
		);
	const result = await calendarWeek(googleCalendar(json, "example#family", request), now);
	expect(request).toHaveBeenCalledTimes(2);
	const [auth, events] = request.mock.calls;
	expect(auth?.[0]).toBe("https://oauth2.googleapis.com/token");
	const jwt = new URLSearchParams(String(auth?.[1]?.body)).get("assertion") ?? "";
	const { payload } = await jwtVerify(jwt, publicKey, {
		issuer: email,
		audience: "https://oauth2.googleapis.com/token",
	});
	expect(payload.scope).toBe("https://www.googleapis.com/auth/calendar.events.readonly");
	const url = new URL(String(events?.[0]));
	expect(url.pathname).toBe("/calendar/v3/calendars/example%23family/events");
	expect(url.searchParams.get("timeMin")).toBe("2027-01-01T00:00:00+09:00");
	expect(url.searchParams.get("timeMax")).toBe("2027-01-08T00:00:00+09:00");
	expect(url.searchParams.get("singleEvents")).toBe("true");
	expect(events?.[1]?.headers).toEqual({ Authorization: "Bearer fixture" });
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
	expect(await calendarWeek({ list }, now)).toContain("取得できません");
	expect(
		await calendarWeek({ list: async () => ({ events: [], truncated: false }) }, now),
	).toContain("予定はありません");
});
it("retains the overflow notice without splitting a title at the LINE response limit", async () => {
	const events = Array.from({ length: 20 }, () => ({
		title: "架".repeat(80),
		start: "2027-01-01 12:00",
		endExclusive: "2027-01-01 13:00",
		allDay: false,
	}));
	const text = await calendarWeek({ list: async () => ({ events, truncated: false }) }, now);
	expect(text.length).toBeLessThanOrEqual(2000);
	expect(text).toContain("続き");
});
