import { env } from "cloudflare:workers";
import { base64url } from "jose";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import profiles from "../../migrations/0007_family_profiles.sql?raw";
import accounts from "../../migrations/0012_personal_calendars.sql?raw";
import { calendarSettings } from "../../src/bootstrap/calendar-settings";
import { sharedCalendar } from "../../src/bootstrap/shared-calendar";
import { createWeb } from "../../src/bootstrap/web";
import { calendarAccounts } from "../../src/infrastructure/persistence/d1/calendar-accounts";
import { webRouter } from "../../src/presentation/router/web";
const db = (env as unknown as { DB: D1Database }).DB;
const group = `C${"b".repeat(32)}`;
const speaker = `U${"a".repeat(32)}`;
const config = {
	DB: db,
	LINE_ALLOWED_GROUP_ID: group,
	LINE_LOGIN_CHANNEL_ID: "line",
	LINE_LOGIN_CHANNEL_SECRET: "example",
	GOOGLE_CALENDAR_CLIENT_ID: "google",
	GOOGLE_CALENDAR_CLIENT_SECRET: "fixture",
	CALENDAR_TOKEN_KEY: base64url.encode(crypto.getRandomValues(new Uint8Array(32))),
};
const service = calendarSettings(config, db, group);
const repo = calendarAccounts(db, group);
const redirect = "https://unit.invalid/app/calendar/callback";
beforeAll(async () => {
	for (const sql of [profiles, accounts])
		await db.exec(sql.replace(/--[^\n]*/g, "").replace(/\n/g, " "));
});
beforeEach(async () => {
	await db.prepare("DELETE FROM family_profiles WHERE group_id=?").bind(group).run();
	await db
		.prepare(
			"INSERT INTO family_profiles(group_id,speaker,names_json,confirmed_at) VALUES(?,?,?,1)",
		)
		.bind(group, speaker, '["架空"]')
		.run();
});
it("binds a one-time OAuth state to the verified browser and owner, enforces sharing and removes grants", async () => {
	const line = await service.begin("alice", "line", redirect);
	const state = new URL(line.url).searchParams.get("state") ?? "";
	const mock = vi.fn<typeof fetch>();
	const original = globalThis.fetch;
	globalThis.fetch = mock;
	try {
		await expect(service.finish("bob", state, line.verifier, redirect, "code")).rejects.toThrow();
		await expect(service.finish("alice", state, "wrong", redirect, "code")).rejects.toThrow();
		expect(mock).not.toHaveBeenCalled();
		mock
			.mockResolvedValueOnce(Response.json({ id_token: "id" }))
			.mockResolvedValueOnce(Response.json({ sub: speaker, nonce: state }));
		await service.finish("alice", state, line.verifier, redirect, "code");
		await expect(service.finish("alice", state, line.verifier, redirect, "code")).rejects.toThrow();
		expect((await service.settings("alice")).name).toBe("架空");
		await expect(repo.link("bob", speaker)).rejects.toThrow();
		const google = await service.begin("alice", "google", redirect);
		const url = new URL(google.url);
		const scope = url.searchParams.get("scope");
		expect(scope?.split(" ")).not.toContain(
			"https://www.googleapis.com/auth/calendar.events.owned",
		);
		mock
			.mockResolvedValueOnce(
				Response.json({ access_token: "example", refresh_token: "never-store-plaintext", scope }),
			)
			.mockResolvedValueOnce(
				Response.json({ sub: "fixture", email: "me@example.invalid", email_verified: true }),
			)
			.mockResolvedValueOnce(
				Response.json({ items: [{ id: "remote", summary: "Private label", accessRole: "owner" }] }),
			);
		await service.finish(
			"alice",
			url.searchParams.get("state") ?? "",
			google.verifier,
			redirect,
			"code",
		);
		const account = (await service.settings("alice")).accounts[0];
		const item = account?.calendars[0];
		if (!item || !account) throw Error("Missing calendar");
		expect(item.sharing).toBe("off");
		expect((await service.settings("bob")).accounts).toEqual([]);
		expect(await repo.shared()).toEqual([]);
		expect(await db.prepare("SELECT token FROM google_connections").first("token")).not.toContain(
			"never-store-plaintext",
		);
		await expect(service.events("alice", item.ref, "2027-01-01")).rejects.toThrow();
		await service.share("alice", item.ref, "private", 1);
		expect(await repo.shared()).toEqual([]);
		await expect(service.share("alice", item.ref, "details", 1)).rejects.toThrow();
		await service.share("alice", item.ref, "busy", 2);
		const guard = vi.fn();
		const calendar = sharedCalendar(config, group, speaker, guard);
		mock.mockResolvedValueOnce(Response.json({ access_token: "token" })).mockResolvedValueOnce(
			Response.json({
				calendars: {
					remote: { busy: [{ start: "2027-01-01T00:00:00Z", end: "2027-01-01T01:00:00Z" }] },
				},
			}),
		);
		const result = await calendar?.list("2027-01-01", "2027-01-02");
		expect(result?.events[0]).toMatchObject({
			title: "質問者本人・予定あり",
			start: "2027-01-01 09:00",
		});
		expect(mock.mock.lastCall?.[0]).toMatch(/freeBusy$/);
		expect(JSON.stringify(result)).not.toContain("Private label");
		await service.share("alice", item.ref, "off", 3);
		expect(await guard.mock.calls[0]?.[0]()).toBe(false);
		await db.prepare("DELETE FROM family_profiles WHERE group_id=?").bind(group).run();
		expect(await repo.member("alice")).toBeNull();
		expect(await db.prepare("SELECT count(*) AS n FROM user_calendars").first("n")).toBe(0);
	} finally {
		globalThis.fetch = original;
	}
});

it("rejects mismatched origins, other members, and forged calendar identifiers", async () => {
	const web = createWeb({
		...config,
		ASSETS: { fetch: async () => new Response("") },
		WEB_ACCESS_TEAM: "test",
		WEB_ACCESS_AUD: "test",
		WEB_ACCESS_EMAILS: "a@example.invalid",
	});
	if (!web) throw Error();
	const app = webRouter({ ...web, verify: async (owner: string) => ({ owner }) });
	const headers = {
		"Cf-Access-Jwt-Assertion": "alice",
		"Content-Type": "application/json",
		"X-Calendar-Request": "1",
		Origin: "https://unit.invalid",
	};
	const post = (body: unknown, extra = {}) =>
		app.request("https://unit.invalid/api/calendar", {
			method: "POST",
			headers: { ...headers, ...extra },
			body: JSON.stringify(body),
		});
	expect(
		(await post({ type: "begin", provider: "line" }, { Origin: "https://other.invalid" })).status,
	).toBe(403);
	expect((await post({ type: "begin", provider: "line", owner: "bob" })).status).toBe(400);
	const response = await post({ type: "begin", provider: "line" });
	expect(response.status).toBe(200);
	expect(response.headers.get("Set-Cookie")).toContain("HttpOnly");
	expect(response.headers.get("Cache-Control")).toContain("no-store");
	expect(await response.text()).not.toContain("verifier");
	await repo.link("alice", speaker);
	const other = `U${"c".repeat(32)}`;
	await db
		.prepare(
			"INSERT INTO family_profiles(group_id,speaker,names_json,confirmed_at) VALUES(?,?,?,1)",
		)
		.bind(group, other, '["別人"]')
		.run();
	await repo.link("bob", other);
	const me = await repo.member("alice");
	if (!me) throw Error();
	const id = crypto.randomUUID();
	await repo.save(
		{
			id,
			token: "hidden",
			member: me.id,
			subject: "a",
			email: "test@example.invalid",
			writable: 1,
		},
		[{ id: "remote", summary: "Example" }],
	);
	const ref = (await service.settings("alice")).accounts[0]?.calendars[0]?.ref;
	const bob = { "Cf-Access-Jwt-Assertion": "bob" };
	expect((await post({ type: "share", ref, version: 1, sharing: "details" }, bob)).status).toBe(
		409,
	);
	expect((await post({ type: "share", ref, version: 1, sharing: "private" })).status).toBe(200);
	expect((await post({ type: "events", ref, start: "2027-01-01" }, bob)).status).toBe(409);
	expect((await post({ type: "remove", ref: id }, bob)).status).toBe(409);
	expect(
		(
			await post(
				{ type: "write", ref, title: "test", start: "2027-01-02T10:00", end: "2027-01-02T11:00" },
				bob,
			)
		).status,
	).toBe(409);
	expect((await post({ type: "unlink" })).status).toBe(200);
	expect((await service.settings("alice")).accounts).toEqual([]);
});
