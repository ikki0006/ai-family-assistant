import { env } from "cloudflare:workers";
import { base64url } from "jose";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import profiles from "../../migrations/0007_family_profiles.sql?raw";
import accounts from "../../migrations/0012_personal_calendars.sql?raw";
import links from "../../migrations/0013_family_link_codes.sql?raw";
import editors from "../../migrations/0014_calendar_editors.sql?raw";
import { calendarSettings } from "../../src/bootstrap/calendar-settings";
import { sharedCalendar } from "../../src/bootstrap/shared-calendar";
import { createWeb } from "../../src/bootstrap/web";
import { calendarAccounts } from "../../src/infrastructure/persistence/d1/calendar-accounts";
import { profileLinks } from "../../src/infrastructure/persistence/d1/profile-links";
import { webRouter } from "../../src/presentation/router/web";
const db = (env as unknown as { DB: D1Database }).DB;
const group = `C${"b".repeat(32)}`;
const speaker = `U${"a".repeat(32)}`;
const config = {
	DB: db,
	LINE_ALLOWED_GROUP_ID: group,

	GOOGLE_CALENDAR_CLIENT_ID: "google",
	GOOGLE_CALENDAR_CLIENT_SECRET: "fixture",
	CALENDAR_TOKEN_KEY: base64url.encode(crypto.getRandomValues(new Uint8Array(32))),
};
const service = calendarSettings(config, db, group);
const repo = calendarAccounts(db, group);
const redirect = "https://unit.invalid/app/calendar/callback";
beforeAll(async () => {
	for (const sql of [profiles, accounts, links, editors])
		await db.exec(sql.replace(/--[^\n]*/g, "").replace(/\n/g, " "));
});
beforeEach(async () => {
	await db.exec("DELETE FROM family_link_codes");
	await db.prepare("DELETE FROM family_profiles WHERE group_id=?").bind(group).run();
	await db
		.prepare(
			"INSERT INTO family_profiles(group_id,speaker,names_json,confirmed_at) VALUES(?,?,?,1)",
		)
		.bind(group, speaker, '["架空"]')
		.run();
});
async function profile(owner: string, name: string) {
	const p = (await service.settings(owner)).profiles.find(
		(p) => (p.names[0] ?? p.pending[0]) === name,
	);
	if (!p) throw Error("Missing profile");
	return p;
}
it("binds a one-time OAuth state to the verified browser and owner, enforces sharing and removes grants", async () => {
	const alice = await profile("alice", "架空");
	const bob = await profile("bob", "架空");
	await service.link("alice", alice.ref);
	const google = await service.begin("alice", redirect);
	const url = new URL(google.url);
	const state = url.searchParams.get("state") ?? "";
	const mock = vi.fn<typeof fetch>();
	const original = globalThis.fetch;
	globalThis.fetch = mock;
	try {
		await expect(service.finish("bob", state, google.verifier, redirect, "code")).rejects.toThrow();
		await expect(service.finish("alice", state, "wrong", redirect, "code")).rejects.toThrow();
		expect(mock).not.toHaveBeenCalled();
		expect((await service.settings("alice")).name).toBe("架空");
		await expect(service.link("bob", bob.ref)).rejects.toThrow();
		const scope = url.searchParams.get("scope");
		expect(scope?.split(" ")).not.toContain(
			"https://www.googleapis.com/auth/calendar.events.owned.readonly",
		);
		expect(scope?.split(" ")).toContain("https://www.googleapis.com/auth/calendar.events.owned");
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
		await expect(
			service.finish("alice", state, google.verifier, redirect, "code"),
		).rejects.toThrow();
		const account = (await service.settings("alice")).accounts[0];
		const item = account?.calendars[0];
		if (!item || !account) throw Error("Missing calendar");
		expect(item.sharing).toBe("off");
		expect((await service.settings("bob")).accounts).toEqual([]);
		expect(await repo.shared()).toEqual([]);
		expect(await db.prepare("SELECT token FROM google_connections").first("token")).not.toContain(
			"never-store-plaintext",
		);
		expect(item.editors).toBe("none");
		await service.share("alice", item.ref, "off", 1, "none");
		expect(await repo.shared()).toEqual([]);
		await expect(service.share("alice", item.ref, "details", 1, "owner")).rejects.toThrow();
		await service.share("alice", item.ref, "busy", 2, "none");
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
		// Exercise workerd's Request parser even though the Google responses are mocked.
		expect(mock).toHaveBeenCalledTimes(5);
		for (const [input, init] of mock.mock.calls) {
			expect(new Request(input, init).redirect).toBe("manual");
		}
		expect(JSON.stringify(result)).not.toContain("Private label");
		mock
			.mockResolvedValueOnce(Response.json({ access_token: "check" }))
			.mockResolvedValueOnce(Response.json({ kind: "calendar#calendarList" }));
		await service.check("alice", account.ref);
		expect(mock.mock.lastCall?.[0]).toContain("/calendarList?maxResults=1&fields=kind");
		await service.share("alice", item.ref, "off", 3, "none");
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
	expect((await post({ type: "begin", provider: "line" })).status).toBe(400);
	const refAlice = (await profile("alice", "架空")).ref;
	expect(
		(await post({ type: "link", ref: refAlice }, { Origin: "https://other.invalid" })).status,
	).toBe(403);
	expect((await post({ type: "link", ref: refAlice, owner: "bob" })).status).toBe(400);
	expect((await post({ type: "link", ref: refAlice })).status).toBe(200);
	const response = await post({ type: "begin" });
	expect(response.status).toBe(200);
	expect(response.headers.get("Set-Cookie")).toContain("HttpOnly");
	expect(response.headers.get("Cache-Control")).toContain("no-store");
	expect(await response.text()).not.toContain("verifier");

	const other = `U${"c".repeat(32)}`;
	await db
		.prepare(
			"INSERT INTO family_profiles(group_id,speaker,names_json,confirmed_at) VALUES(?,?,?,1)",
		)
		.bind(group, other, '["別人"]')
		.run();
	await service.link("bob", (await profile("bob", "別人")).ref);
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
	expect(
		(await post({ type: "share", ref, version: 1, sharing: "details", editors: "family" }, bob))
			.status,
	).toBe(409);
	expect(
		(await post({ type: "share", ref, version: 1, sharing: "busy", editors: "family" })).status,
	).toBe(400);
	expect(
		(await post({ type: "share", ref, version: 1, sharing: "details", editors: "owner" })).status,
	).toBe(200);
	expect((await post({ type: "events", ref, start: "2027-01-01" }, bob)).status).toBe(400);
	expect((await post({ type: "events", ref, start: "2027-01-01" })).status).toBe(400);
	expect((await post({ type: "check", ref: id }, bob)).status).toBe(409);
	expect((await post({ type: "remove", ref: id }, bob)).status).toBe(409);
	expect(
		(
			await post(
				{ type: "write", ref, title: "test", start: "2027-01-02T10:00", end: "2027-01-02T11:00" },
				bob,
			)
		).status,
	).toBe(400);
	await db.prepare("UPDATE google_connections SET writable=0 WHERE id=?").bind(id).run();
	expect(
		(await post({ type: "share", ref, version: 2, sharing: "details", editors: "family" })).status,
	).toBe(409);
	expect(await repo.editable(speaker)).toEqual([]);
	expect((await post({ type: "unlink" })).status).toBe(200);
	expect((await service.settings("alice")).accounts).toEqual([]);
});

it("shows only the current family, explicitly confirms pending names and protects linked members", async () => {
	const other = `U${"d".repeat(32)}`;
	await db
		.prepare(
			"INSERT INTO family_profiles(group_id,speaker,pending_json,source_ids_json) VALUES(?,?,?,?),('other',?,'[\"別の家族\"]','[]')",
		)
		.bind(group, other, '["候補","別名"]', '["original-message"]', speaker)
		.run();
	const settings = await service.settings("alice");
	expect(settings.profiles).toHaveLength(2);
	for (const value of [speaker, other, "original-message", "別の家族", "alice"])
		expect(JSON.stringify(settings)).not.toContain(value);
	const candidate = await profile("alice", "候補");
	expect(candidate).toMatchObject({ names: [], pending: ["候補", "別名"], status: "available" });
	await expect(service.link("bob", candidate.ref)).rejects.toThrow();
	await expect(service.begin("alice", redirect)).rejects.toThrow();
	await service.link("alice", candidate.ref);
	expect(await profile("alice", "候補")).toMatchObject({
		names: ["候補", "別名"],
		pending: [],
		status: "self",
	});
	const used = await profile("bob", "候補");
	expect(used.status).toBe("linked");
	await expect(service.link("bob", used.ref)).rejects.toThrow();
	await expect(service.link("alice", (await profile("alice", "架空")).ref)).rejects.toThrow();
	expect((await service.settings("alice")).name).toBe("候補");
});

it("rejects stale selections and preserves a confirmed name when a new suggestion exists", async () => {
	const original = await profile("alice", "架空");
	await db
		.prepare(
			"UPDATE family_profiles SET pending_json='[\"新案\"]',version=version+1 WHERE group_id=?",
		)
		.bind(group)
		.run();
	await expect(service.link("alice", original.ref)).rejects.toThrow();
	await service.link("alice", (await profile("alice", "架空")).ref);
	expect(await profile("alice", "架空")).toMatchObject({ names: ["架空"], pending: ["新案"] });
});

it("binds matching codes to one speaker, owner and group and requires a Web confirmation for duplicate names", async () => {
	const other = `U${"d".repeat(32)}`;
	const store = profileLinks(db, group);
	await service.issueCode("alice", "架空");
	const first = (await service.settings("alice")).linkCode;
	if (!first) throw Error();
	expect(first.code).toMatch(/^\d{6}$/);
	expect((await service.settings("bob")).linkCode).toBeNull();
	await service.issueCode("alice", "架空");
	const code = (await store.code("alice"))?.code ?? "";
	expect(await store.claim(first.code, other, "m1", Date.now())).toBe(false);
	expect(await profileLinks(db, "other").claim(code, other, "m2", Date.now())).toBe(false);
	expect(await store.claim(code, other, "m3", Date.now())).toBe(true);
	expect(await store.claim(code, speaker, "m4", Date.now())).toBe(false);
	const settings = await service.settings("alice");
	expect(settings.linkCode).toBeNull();
	expect(settings.name).toBeNull();
	const matched = settings.profiles.find((p) => p.matched);
	const otherRef = settings.profiles.find((p) => !p.matched)?.ref ?? "";
	expect(matched).toMatchObject({ pending: ["架空"], ambiguous: true });
	await expect(service.link("alice", otherRef)).rejects.toThrow();
	await service.link("alice", matched?.ref ?? "");
	expect((await repo.member("alice"))?.name).toBe("架空");
	expect(await store.code("alice")).toBeNull();
	await expect(service.issueCode("alice", "test")).rejects.toThrow();
});

it("does not accept expired codes", async () => {
	const store = profileLinks(db, group);
	await service.issueCode("alice", "テスト");
	const code = (await store.code("alice"))?.code ?? "";
	await db.exec("UPDATE family_link_codes SET expires=0");
	expect(await store.claim(code, speaker, "m", Date.now())).toBe(false);
	expect((await service.settings("alice")).linkCode).toBeNull();
});

it("handles a pasted code only in the allowed LINE group without sending it to the model or storing its digits in chat", async () => {
	const { runInDurableObject } = await import("cloudflare:test");
	const ns = (
		env as unknown as {
			CONVERSATIONS: DurableObjectNamespace<
				import("../../src/bootstrap/family-conversation-agent").FamilyConversationAgent
			>;
		}
	).CONVERSATIONS;
	await service.issueCode("alice", "新人");
	const code = (await service.settings("alice")).linkCode?.code;
	const other = `U${"c".repeat(32)}`;
	const inbound = {
		chatType: "group" as const,
		groupId: group,
		speaker: other,
		mentioned: false,
		text: `連携 ${code}`,
		replyToken: "reply",
		eventId: "test-event",
		messageId: "test-msg",
		occurredAt: Date.now(),
	};
	await runInDurableObject(ns.get(ns.idFromName(crypto.randomUUID())), async (instance, state) => {
		Object.defineProperty(instance, "env", {
			value: { ...config, LINE_CHANNEL_ACCESS_TOKEN: "test" },
			configurable: true,
		});
		const mock = vi
			.fn<typeof fetch>()
			.mockResolvedValue(Response.json({ sentMessages: [{ id: "answer" }] }));
		const original = globalThis.fetch;
		globalThis.fetch = mock;
		try {
			await instance.receive({ ...inbound, groupId: "outside" });
			expect(mock).not.toHaveBeenCalled();
			await instance.receive(inbound);
			expect(mock).toHaveBeenCalledTimes(1);
			expect(mock.mock.calls[0]?.[0]).toBe("https://api.line.me/v2/bot/message/reply");
			expect(mock.mock.calls[0]?.[1]?.body).toContain("受け付けました");
			expect(mock.mock.calls[0]?.[1]?.body).not.toContain(inbound.text);
			const history = await instance.webTopics({ page: 1 });
			expect(JSON.stringify(history)).not.toContain(inbound.text);
			expect(state.storage.sql.exec("SELECT count(*) AS n FROM family_messages").one().n).toBe(2);
			expect(await profile("alice", "新人")).toMatchObject({ matched: true, status: "available" });
			expect(await repo.member("alice")).toBeNull();
		} finally {
			globalThis.fetch = original;
		}
	});
});

it.each([
	["cancel", "failed-denied"],
	["unknown", "failed"],
	["missing-cookie", "failed-session"],
	["expired", "failed-session"],
	["client", "failed-client"],
	["grant", "failed-grant"],
	["network", "failed-token"],
	["token-redirect", "failed-token"],
	["list-redirect", "failed-calendar-list"],
	["partial", "failed-scope"],
	["no-refresh", "failed-refresh"],
	["unverified", "failed-identity"],
	["key", "failed-key"],
	["disabled", "failed-api-disabled"],
	["insufficient", "failed-scope"],
	["unavailable", "failed-calendar-list"],
	["duplicate", "failed-save"],
	["ok", "linked"],
])("returns only a safe Google callback category for %s", async (scenario, expected) => {
	await service.link("alice", (await profile("alice", "架空")).ref);
	const web = createWeb({
		...config,
		CALENDAR_TOKEN_KEY: scenario === "key" ? "malformed-secret" : config.CALENDAR_TOKEN_KEY,
		ASSETS: { fetch: async () => new Response("") },
		WEB_ACCESS_TEAM: "test",
		WEB_ACCESS_AUD: "test",
		WEB_ACCESS_EMAILS: "a@example.invalid",
	});
	if (!web) throw Error();
	const app = webRouter({ ...web, verify: async (owner: string) => ({ owner }) });
	const auth = { "Cf-Access-Jwt-Assertion": "alice" };
	const begin = await app.request("https://unit.invalid/api/calendar", {
		method: "POST",
		headers: {
			...auth,
			Origin: "https://unit.invalid",
			"Content-Type": "application/json",
			"X-Calendar-Request": "1",
		},
		body: JSON.stringify({ type: "begin" }),
	});
	const cookie = begin.headers.get("set-cookie")?.split(";")[0] ?? "";
	const params = new URL(((await begin.json()) as { url: string }).url).searchParams;
	const callback = new URL("https://unit.invalid/calendar/callback");
	callback.searchParams.set("state", params.get("state") ?? "");
	if (scenario === "expired") await db.exec("UPDATE calendar_grants SET expires=0");
	if (scenario === "cancel" || scenario === "unknown") {
		callback.searchParams.set("error", scenario === "cancel" ? "access_denied" : "private-message");
		callback.searchParams.set("error_description", "private-details");
	} else callback.searchParams.set("code", "sensitive-code");

	const mock = vi.fn<typeof fetch>();
	if (scenario === "token-redirect")
		mock.mockResolvedValueOnce(Response.redirect("https://other.invalid/", 307));
	if (scenario === "network") mock.mockRejectedValueOnce(Error("sensitive-error"));
	if (scenario === "client" || scenario === "grant")
		mock.mockResolvedValueOnce(
			Response.json(
				{ error: `invalid_${scenario}`, error_description: "private" },
				{ status: 400 },
			),
		);
	mock
		.mockResolvedValueOnce(
			Response.json({
				access_token: "secret",
				refresh_token: scenario === "no-refresh" ? undefined : "private",
				scope: scenario === "partial" ? "openid email" : params.get("scope"),
			}),
		)
		.mockResolvedValueOnce(
			Response.json({
				sub: "example",
				email: "test@example.invalid",
				email_verified: scenario !== "unverified",
			}),
		);
	if (scenario === "disabled" || scenario === "insufficient")
		mock.mockResolvedValueOnce(
			Response.json(
				{
					error: {
						message: "sensitive",
						details: [
							{
								reason:
									scenario === "disabled" ? "SERVICE_DISABLED" : "ACCESS_TOKEN_SCOPE_INSUFFICIENT",
							},
						],
					},
				},
				{ status: 403 },
			),
		);
	if (scenario === "list-redirect")
		mock.mockResolvedValueOnce(Response.redirect("https://other.invalid/", 302));
	if (scenario === "unavailable")
		mock.mockResolvedValueOnce(new Response("private", { status: 503 }));
	const item = { id: "calendar", summary: "private", accessRole: "owner" };
	mock.mockResolvedValueOnce(
		Response.json({ items: scenario === "duplicate" ? [item, item] : [item] }),
	);
	vi.stubGlobal("fetch", mock);
	try {
		const result = await app.request(callback.href, {
			headers: { ...auth, Cookie: scenario === "missing-cookie" ? "" : cookie },
		});
		expect(result.status).toBe(303);
		expect(result.headers.get("Location")).toBe(`/app/?view=reminders&settings=family#${expected}`);
		expect((await service.settings("alice")).accounts).toHaveLength(scenario === "ok" ? 1 : 0);
		if (scenario === "token-redirect") expect(mock).toHaveBeenCalledTimes(1);
		if (scenario === "list-redirect") expect(mock).toHaveBeenCalledTimes(3);
		if (["cancel", "unknown", "missing-cookie", "expired"].includes(scenario))
			expect(mock).not.toHaveBeenCalled();
	} finally {
		vi.unstubAllGlobals();
	}
});
