import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";
import { beforeAll, expect, it, vi } from "vitest";
import garbage from "../../migrations/0002_garbage_reminders.sql?raw";
import initial from "../../migrations/0003_reminders.sql?raw";
import calendar from "../../migrations/0006_calendar_reminders.sql?raw";
import profilesMigration from "../../migrations/0007_family_profiles.sql?raw";
import listsMigration from "../../migrations/0008_family_lists.sql?raw";
import tasksMigration from "../../migrations/0009_family_tasks.sql?raw";
import start from "../../migrations/0011_reminder_event_time.sql?raw";
import { getHealth } from "../../src/application/health/get-health";
import { createWeb } from "../../src/bootstrap/web";
import { createAccessVerifier } from "../../src/infrastructure/auth/cloudflare-access";
import { createReminderRepository } from "../../src/infrastructure/persistence/d1/reminders";
import { createRouter } from "../../src/presentation/router/create-router";

const db = (env as unknown as { DB: D1Database }).DB;
const emails = ["one@example.test", "two@example.test"];
const issuer = "https://family.cloudflareaccess.com";
const audience = "web";
const group = `C${"a".repeat(32)}`;
const bindings = {
	DB: db,
	LINE_ALLOWED_GROUP_ID: group,
	WEB_ACCESS_TEAM: "family",
	WEB_ACCESS_EMAILS: emails.join(","),
	WEB_ACCESS_AUD: audience,
	ASSETS: { fetch: vi.fn(async () => new Response("app")) },
};
const keys = await generateKeyPair("RS256", { extractable: true });
const verify = createAccessVerifier(
	{ issuer, audience, emails },
	createLocalJWKSet({ keys: [{ ...(await exportJWK(keys.publicKey)), alg: "RS256" }] }),
);
const web = createWeb(bindings);
if (!web) throw new Error("Missing Web dependencies");
const list = vi.fn(web.list);
const router = createRouter({ getHealth, web: { ...web, verify, list } });
const api = "/app/api/reminders";
const mascot = "/app/assets/welcome-abc.webp";
const extraPaths = [
	"/app/api/recurring",
	"/app/api/lists",
	"/app/api/tasks",
	"/app/api/collections",
	"/app/api/jobs",
	"/app/api/spaces",
	"/app/api/report",
];
async function headers(email = emails[0], aud = audience, expires = "5m") {
	const jwt = await new SignJWT({ email })
		.setProtectedHeader({ alg: "RS256" })
		.setIssuer(issuer)
		.setAudience(aud)
		.setSubject("fixture")
		.setIssuedAt()
		.setExpirationTime(expires)
		.sign(keys.privateKey);
	return { "Cf-Access-Jwt-Assertion": jwt };
}
beforeAll(async () => {
	for (const migration of [
		initial,
		calendar,
		start,
		garbage,
		profilesMigration,
		listsMigration,
		tasksMigration,
	])
		await db.exec(migration.replace(/--[^\n]*/g, "").replace(/\n/g, " "));
	const repo = createReminderRepository(db);
	await repo.create(group, "internal", "音楽会", { kind: "once", at: 100, eventAt: 200 });
	await repo.create("other", "private", "別の家族", { kind: "once", at: 110 });
	await repo.create(group, "removed", "削除済み", { kind: "once", at: 150 });
	await db.prepare("UPDATE reminders SET status='deleted' WHERE id='removed'").run();
});
it("requires dedicated Web Access on the page, assets and API before any reads", async () => {
	list.mockClear();
	bindings.ASSETS.fetch.mockClear();
	for (const path of ["/app", "/app/", "/app/assets/app.js", mascot, api, ...extraPaths]) {
		expect((await router.request(path)).status).toBe(401);
		expect(
			(await router.request(path, { headers: await headers("other@example.test") })).status,
		).toBe(403);
	}
	for (const h of [
		await headers(emails[0], "mcp"),
		await headers(emails[0], audience, "-1h"),
		{ "Cf-Access-Jwt-Assertion": "invalid" },
	]) {
		expect((await router.request(api, { headers: h })).status).toBe(403);
	}
	expect(list).not.toHaveBeenCalled();
	expect(bindings.ASSETS.fetch).not.toHaveBeenCalled();
});
it("lets both family members read only the configured group without exposing event or group keys", async () => {
	for (const email of emails) {
		const h = await headers(email);
		const res = await router.request(`${api}?group_id=other`, { headers: h });
		expect(res.status).toBe(200);
		expect(res.headers.get("cache-control")).toContain("no-store");
		expect(await res.json()).toEqual({
			reminders: [
				{
					title: "音楽会",
					status: "active",
					notificationAt: 100,
					eventAt: 200,
					recurring: false,
					recurrence: "単発",
				},
			],
		});
		expect((await router.request(api, { method: "POST", headers: h })).status).toBe(404);
	}
});
it("serves only app assets behind authentication and leaves health public", async () => {
	const h = await headers();
	const res = await router.request("/app/", { headers: h });
	expect(await res.text()).toBe("app");
	expect(bindings.ASSETS.fetch).toHaveBeenCalledWith("http://localhost/app/index.html");
	expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
	expect((await router.request("/app/assets/index-abc.js", { headers: h })).status).toBe(200);
	expect((await router.request(mascot, { headers: h })).status).toBe(200);
	expect((await router.request("/app/assets/other.html", { headers: h })).status).toBe(404);
	expect((await router.request("/app/other", { headers: h })).status).toBe(404);
	expect((await router.request("/health")).status).toBe(200);
});
it("fails closed without Web settings or when configured to accept MCP's audience", async () => {
	expect(createWeb({ ...bindings, MCP_ACCESS_AUD: audience })).toBeUndefined();
	expect(createWeb({ ...bindings, WEB_ACCESS_EMAILS: "" })).toBeUndefined();
	expect(createWeb({ ...bindings, LINE_ALLOWED_GROUP_ID: "other" })).toBeUndefined();
	expect((await createRouter({ getHealth }).request(api)).status).toBe(503);
});

it("keeps all views read-only, scoped to the allowed family and free of internal IDs", async () => {
	const h = await headers();
	for (const path of extraPaths) {
		expect((await router.request(path, { method: "POST", headers: h })).status).toBe(404);
		expect((await router.request(path, { headers: await headers(emails[0], "mcp") })).status).toBe(
			403,
		);
	}
	for (const id of [group, "other"]) {
		const name = id === group ? "買い物" : "private";
		const lists = [
			{
				name,
				id: "internal",
				aliases: ["private"],
				items: [{ text: "パン", note: "朝食用", id: "internal" }],
			},
		];
		await db
			.prepare(
				"INSERT INTO family_profiles(group_id,speaker,names_json,pending_json) VALUES(?,?,?,?)",
			)
			.bind(
				id,
				"internal",
				JSON.stringify([id === group ? "春" : "private", "alias"]),
				JSON.stringify(["unconfirmed"]),
			)
			.run();
		const tasks = [
			{
				id: "internal",
				title: id === group ? "掃除" : "private",
				schedule: { kind: "once", at: 100 },
				members: [{ name: "依頼した本人", speaker: "internal" }],
				status: "active",
				nextAt: null,
				occurrences: [{ id: "internal", dueAt: 100, speaker: "internal", doneAt: null }],
			},
		];
		await db
			.prepare("INSERT INTO family_list_state(group_id,lists_json) VALUES(?,?)")
			.bind(id, JSON.stringify(lists))
			.run();
		await db
			.prepare("INSERT INTO family_task_state(group_id,tasks_json) VALUES(?,?)")
			.bind(id, JSON.stringify(tasks))
			.run();
	}
	const read = async (key: string) => {
		const res = await router.request(`/app/api/${key}?group_id=other`, { headers: h });
		expect(res.status).toBe(200);
		expect(res.headers.get("cache-control")).toContain("no-store");
		return res.json();
	};
	expect(await read("tasks")).toEqual({
		tasks: [
			{
				title: "掃除",
				status: "active",
				recurrence: "単発",
				members: [{ name: "春", pending: 1, dueAt: 100 }],
			},
		],
	});
	expect(await read("lists")).toEqual({
		lists: [{ name: "買い物", items: [{ text: "パン", note: "朝食用" }] }],
	});
	expect(await read("collections")).toEqual({ collections: null });
	const repo = createReminderRepository(db);
	await repo.create("other", "private-repeat", "別グループ", { kind: "weekly", at: 900 });
	await repo.create(group, "repeat", "水やり", { kind: "weekly", at: 900 });
	await db.prepare("UPDATE reminders SET status='paused' WHERE id='repeat'").run();
	expect(await read("recurring")).toEqual({
		recurring: [
			{
				title: "水やり",
				status: "paused",
				notificationAt: 900,
				eventAt: null,
				recurrence: "毎週",
				recurring: true,
			},
		],
	});
});

it("uses the configured family for the read-only research view", async () => {
	const conversations = (
		env as unknown as {
			CONVERSATIONS: DurableObjectNamespace<
				import("../../src/bootstrap/family-conversation-agent").FamilyConversationAgent
			>;
		}
	).CONVERSATIONS;
	const deps = createWeb({ ...bindings, CONVERSATIONS: conversations });
	if (!deps) throw Error();
	const app = createRouter({ getHealth, web: { ...deps, verify } });
	const res = await app.request("/app/api/jobs?group=other", { headers: await headers() });
	expect(res.status).toBe(200);
	expect(res.headers.get("cache-control")).toContain("no-store");
	expect(await res.json()).toEqual({ jobs: [] });
	await runInDurableObject(conversations.get(conversations.idFromName(group)), async (_, state) => {
		const sql = state.storage.sql;
		sql.exec("INSERT INTO threads(id,created_at,last_message_at)VALUES('topic',1,1)");
		sql.exec(
			"INSERT INTO research_jobs(id,thread,goal,query,due,remaining,available,pending,status) VALUES('internal','topic','架空の展示','private',100,1,200,'draft','running')",
		);
	});
	const populated = await app.request("/app/api/jobs?group=other", { headers: await headers() });
	expect(await populated.json()).toEqual({
		jobs: [
			{
				goal: "架空の展示",
				status: "running",
				next: null,
				remaining: 1,
				last: "",
				checked: null,
				history: [],
			},
		],
	});
});

it("returns only the requested latest document through Web Access", async () => {
	const key = crypto.randomUUID();
	const result = {
		goal: "架空の展示",
		status: "completed" as const,
		next: null,
		remaining: 0,
		last: "非公開",
		checked: 100,
		history: [],
		document: { key, version: 2, markdown: "**公開資料**" },
	};
	const app = createRouter({ getHealth, web: { ...web, verify, jobs: async () => [result] } });
	const path = "/app/api/report";
	const h = await headers();
	expect((await app.request(path, { headers: h })).status).toBe(400);
	expect(
		(await app.request(path, { headers: { ...h, "X-Family-Document": crypto.randomUUID() } }))
			.status,
	).toBe(404);
	const response = await app.request(path, { headers: { ...h, "X-Family-Document": key } });
	expect(response.headers.get("Cache-Control")).toContain("no-store");
	expect(await response.json()).toEqual({
		goal: result.goal,
		checked: 100,
		version: 2,
		markdown: "**公開資料**",
	});
});

it("keeps saved editions readable after job expiry and rejects stale links and foreign groups", async () => {
	const conversations = (
		env as unknown as {
			CONVERSATIONS: DurableObjectNamespace<
				import("../../src/bootstrap/family-conversation-agent").FamilyConversationAgent
			>;
		}
	).CONVERSATIONS;
	const family = `C${"b".repeat(32)}`;
	const stub = conversations.get(conversations.idFromName(family));
	const key = crypto.randomUUID();
	const auth = await headers();
	function read(group: string, path: string, fields: Record<string, string> = {}) {
		const deps = createWeb({
			...bindings,
			LINE_ALLOWED_GROUP_ID: group,
			CONVERSATIONS: conversations,
		});
		if (!deps) throw Error();
		return createRouter({ getHealth, web: { ...deps, verify } }).request(
			`/app/api/${path}?group=${family}`,
			{ headers: { ...auth, ...fields } },
		);
	}
	await runInDurableObject(stub, async (_, state) => {
		const sql = state.storage.sql;
		sql.exec("INSERT INTO threads(id,created_at,last_message_at) VALUES('origin',1,1)");
		sql.exec("INSERT INTO spaces VALUES('private-space','お出かけ',1)");
		for (let n = 1; n <= 2; n++) {
			const id = `private-job-${n}`;
			sql.exec(
				"INSERT INTO research_jobs(id,thread,goal,query,due,remaining,available,status,checked,last) VALUES(?,'origin',?,'private-query',1,0,1,'completed',?,?)",
				id,
				`展示${n}`,
				n,
				`本文${n}`,
			);
			sql.exec(
				"INSERT INTO job_documents VALUES(?,?,?,?)",
				id,
				n === 1 ? null : "private-job-1",
				key,
				n,
			);
			sql.exec("INSERT INTO research_runs VALUES(?,1,?,'reported')", id, n);
		}
		sql.exec("UPDATE documents SET space='private-space' WHERE locator=?", key);
	});
	const doc = { "X-Family-Document": key };
	const data = await (await read(family, "jobs", doc)).json<
		import("../../src/application/ports/library").JobPage
	>();
	expect(JSON.stringify(data)).not.toContain("private-");
	expect(data.jobs[0]?.document?.markdown).toBe("本文2");
	const old = data.versions?.[1];
	const space = data.jobs[0]?.space;
	if (!old || !space) throw Error();
	const pinned = { ...doc, "X-Family-Version": "1", "X-Family-Revision": old.ref };
	const run = { "X-Family-Run": old.ref };
	const target = { "X-Family-Space": space.ref };
	expect(await (await read(family, "spaces", target)).json()).toMatchObject({
		spaces: { documents: [{ key, version: 2 }] },
	});
	expect(await (await read(family, "jobs", run)).json()).toMatchObject({
		jobs: [{ events: [{ body: "本文1" }], document: { version: 1 } }],
	});
	expect((await read(group, "jobs", run)).status).toBe(404);
	expect((await read(group, "spaces", target)).status).toBe(404);
	expect((await read(group, "report", doc)).status).toBe(404);
	expect((await read(family, "report", { ...pinned, "X-Family-Version": "2" })).status).toBe(404);
	expect((await read(family, "report", { ...doc, "X-Family-Version": "0" })).status).toBe(400);
	await runInDurableObject(stub, async (_, state) => {
		state.storage.sql.exec("DELETE FROM threads");
	});
	expect((await read(family, "jobs", run)).status).toBe(404);
	expect(await (await read(family, "report", doc)).json()).toMatchObject({
		version: 2,
		markdown: "本文2",
	});
	expect(await (await read(family, "report", pinned)).json()).toMatchObject({
		version: 1,
		markdown: "本文1",
	});
	await runInDurableObject(stub, async (_, state) => {
		state.storage.sql.exec("DELETE FROM documents");
	});
	expect((await read(family, "report", doc)).status).toBe(404);
	expect((await read(family, "report", pinned)).status).toBe(404);
});
