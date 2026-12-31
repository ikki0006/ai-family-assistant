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
import { SessionConversationStore } from "../../src/infrastructure/memory/session-conversation-store";
import { WebLibrary } from "../../src/infrastructure/memory/web-library";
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
	"/app/api/topics",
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
import familySettings from "../../migrations/0015_family_briefings.sql?raw";
beforeAll(async () => {
	await db.exec(familySettings.replaceAll("\n", " "));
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
	expect(await res.json()).toEqual({ jobs: [], more: false });
	await runInDurableObject(conversations.get(conversations.idFromName(group)), async (_, state) => {
		const sql = state.storage.sql;
		sql.exec("INSERT INTO threads(id,created_at,last_message_at)VALUES('topic',1,1)");
		sql.exec(
			"INSERT INTO research_jobs(id,thread,goal,query,due,remaining,available,pending,status) VALUES('internal','topic','架空の展示','private',100,1,200,'draft','running')",
		);
	});
	const populated = await app.request("/app/api/jobs?group=other", { headers: await headers() });
	const firstPage = await populated.json();
	const explicit = await app.request("/app/api/jobs", {
		headers: { ...(await headers()), "X-Family-Page": "1" },
	});
	expect(await explicit.json()).toEqual(firstPage);
	expect(firstPage).toEqual({
		more: false,
		jobs: [
			{
				goal: "架空の展示",
				ref: expect.stringMatching(/^[a-f0-9]{32}$/),
				topic: expect.stringMatching(/^[a-f0-9]{32}$/),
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
	const app = createRouter({
		getHealth,
		web: { ...web, verify, webJobs: async () => ({ jobs: [result] }) },
	});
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
	expect(
		await (await read(family, "spaces", { "X-Family-Catalog": "documents" })).json(),
	).toMatchObject({
		spaces: { documents: [{ key, version: 2, space: "お出かけ", title: "展示1" }] },
	});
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

it("shows family topics, pending and unfiled reports without leaking raw identifiers or expired text", async () => {
	const conversations = (
		env as unknown as {
			CONVERSATIONS: DurableObjectNamespace<
				import("../../src/bootstrap/family-conversation-agent").FamilyConversationAgent
			>;
		}
	).CONVERSATIONS;
	const family = `C${"6".repeat(32)}`;
	const stub = conversations.get(conversations.idFromName(family));
	const key = crypto.randomUUID();
	const auth = await headers();
	function read(path: string, fields: Record<string, string> = {}, scope = family) {
		const deps = createWeb({
			...bindings,
			LINE_ALLOWED_GROUP_ID: scope,
			CONVERSATIONS: conversations,
		});
		if (!deps) throw Error();
		return createRouter({ getHealth, web: { ...deps, verify } }).request(
			`/app/api/${path}?group=${family}`,
			{ headers: { ...auth, ...fields } },
		);
	}
	await runInDurableObject(stub, async (instance, state) => {
		const sql = state.storage.sql;
		const store = new SessionConversationStore(sql, instance.sessions);
		const now = Date.now();
		for (let i = 0; i < 21; i++) {
			const id = `private-message-${i}`;
			await store.append(
				{
					id,
					role: i === 20 ? "assistant" : "user",
					speaker: "private-speaker",
					day: "2026-01-01",
					occurredAt: now - 1000 + i,
					text: `会話${i}`,
				},
				`private-event-${i}`,
				now,
			);
			store.threads.link(id, "private-topic");
		}
		sql.exec("UPDATE family_messages SET at=? WHERE id='private-message-0'", now - 31 * 86400000);
		sql.exec("UPDATE threads SET title='旅行',summary='日程を調整中'");
		sql.exec(
			"INSERT INTO threads(id,created_at,last_message_at,title) VALUES('private-old',1,1,'期限切れ')",
		);
		sql.exec("INSERT INTO spaces VALUES('private-space','京都',1)");
		sql.exec(
			"INSERT INTO research_jobs(id,thread,goal,query,due,remaining,available,status,checked,last) VALUES('private-job','private-topic','日程表','private-query',1,0,1,'completed',1,'本文')",
		);
		sql.exec("INSERT INTO job_documents VALUES('private-job',NULL,?,1)", key);
		sql.exec("INSERT INTO research_runs VALUES('private-job',1,1,'reported')");
		sql.exec(
			"INSERT INTO research_jobs(id,thread,goal,query,due,remaining,available,status) VALUES('private-pending','private-topic','宿泊先','private-query',2,1,1,'planned')",
		);
		sql.exec("INSERT INTO space_plans VALUES('private-pending','private-space')");
	});
	const list = await (await read("topics")).json<{
		topics: import("../../src/application/ports/library").TopicPage;
	}>();
	expect(list.topics.items).toHaveLength(1);
	const ref = list.topics.items[0]?.ref;
	if (!ref) throw Error();
	const target = { "X-Family-Topic": ref };
	expect((await read("topics", target, group)).status).toBe(404);
	expect((await read("topics", { "X-Family-Topic": "private-topic" })).status).toBe(400);
	const data = await (await read("topics", target)).json<typeof list>();
	expect(JSON.stringify([list, data])).not.toContain("private-");
	expect(data.topics.selected).toMatchObject({ summary: "日程を調整中", count: 2 });
	expect(data.topics.messages).toHaveLength(20);
	expect(data.topics.messages[0]?.text).toBe("会話1");
	expect(data.topics.messages.at(-1)).toMatchObject({ role: "assistant", text: "会話20" });
	expect(data.topics.jobs[1]?.document).toBe(key);
	const space = data.topics.jobs[0]?.spaceRef;
	if (!space) throw Error();
	const scoped = { "X-Family-Space": space, "X-Family-Catalog": "jobs" };
	expect((await read("spaces", scoped, group)).status).toBe(404);
	expect((await read("spaces", { "X-Family-Catalog": "jobs" })).status).toBe(400);
	expect(await (await read("spaces", scoped)).json()).toMatchObject({
		spaces: { jobs: [{ goal: "宿泊先", topic: ref }] },
	});
	const overview = { ...scoped, "X-Family-Catalog": "overview" };
	expect((await read("spaces", overview, group)).status).toBe(404);
	const dashboard = await (await read("spaces", overview)).json();
	expect(dashboard).toMatchObject({
		spaces: {
			overview: { active: [{ goal: "宿泊先", pending: 1 }], events: [{ outcome: "created" }] },
			documents: [],
		},
	});
	expect(JSON.stringify(dashboard)).not.toContain("private-");
	const related = { ...scoped, "X-Family-Catalog": "topics" };
	expect(await (await read("spaces", related)).json()).toMatchObject({
		spaces: { topics: [{ ref, count: 1 }] },
	});
	expect(await (await read("spaces", { "X-Family-Space": space })).json()).toMatchObject({
		spaces: { pending: [{ goal: "宿泊先" }] },
	});
	expect(await (await read("spaces", { "X-Family-Catalog": "documents" })).json()).toMatchObject({
		spaces: { documents: [{ title: "日程表", space: null, key }] },
	});
	expect(await (await read("jobs", { "X-Family-Page": "1" })).json()).toMatchObject({
		jobs: [{ topic: ref }, { topic: ref }],
	});
	await runInDurableObject(stub, async (_, state) => {
		const sql = state.storage.sql;
		for (let i = 1; i <= 10; i++) {
			sql.exec(
				"INSERT INTO research_jobs(id,thread,goal,query,due,remaining,available,status) VALUES(?,'private-topic',?,'private-query',?,1,1,'planned')",
				`waiting-${i}`,
				`追加${i}`,
				i + 2,
			);
			sql.exec("INSERT INTO space_plans VALUES(?,'private-space')", `waiting-${i}`);
		}
	});
	expect(
		await (await read("spaces", { "X-Family-Space": space, "X-Family-Page": "2" })).json(),
	).toMatchObject({
		spaces: { pending: [{ goal: "追加10" }], more: false },
	});
	expect(await (await read("spaces", related)).json()).toMatchObject({
		spaces: { topics: [{ ref, count: 11 }] },
	});
	expect(await (await read("spaces", { ...scoped, "X-Family-Page": "2" })).json()).toMatchObject({
		spaces: { jobs: [{ goal: "宿泊先" }], more: false },
	});
	await runInDurableObject(stub, async (instance, state) => {
		const store = new SessionConversationStore(state.storage.sql, instance.sessions);
		await store.forget("private-message-19", Date.now());
	});
	const after = await (await read("topics", target)).json<typeof list>();
	expect(after.topics.selected?.summary).toBe("");
	expect(after.topics.messages.at(-1)?.text).toBe("会話18");
	await runInDurableObject(stub, async (_, state) => {
		state.storage.sql.exec("DELETE FROM threads");
	});
	expect((await read("topics", target)).status).toBe(404);
});

function fillJobs(sql: SqlStorage) {
	sql.exec("INSERT INTO threads(id,created_at,last_message_at) VALUES('load',1,?)", Date.now());
	sql.exec("INSERT INTO spaces VALUES('folder','外出',1)");
	for (let i = 0; i < 10; i++) {
		const id = `internal-${i}`;
		const last = "架空の調査結果".repeat(200);
		sql.exec(
			"INSERT INTO research_jobs(id,thread,goal,query,due,remaining,available,status,checked,last,version) VALUES(?,'load',?,'secret',1,0,1,'completed',?,?,30)",
			id,
			`調査${i}`,
			300 + i,
			last,
		);
		const key = crypto.randomUUID();
		if (i % 2 === 1) sql.exec("INSERT INTO job_documents VALUES(?,NULL,?,1)", id, key);
		for (let n = 1; n <= 30; n++) {
			sql.exec("INSERT INTO research_runs VALUES(?,?,?,'reported')", id, n, n * 10 + i);
		}
		sql.exec("UPDATE documents SET space='folder' WHERE locator=?", key);
	}
}

it("measures a page of ten jobs with thirty runs each while LINE delivery holds the family lock", async ({
	annotate,
}) => {
	const ns = (
		env as unknown as {
			CONVERSATIONS: DurableObjectNamespace<
				import("../../src/bootstrap/family-conversation-agent").FamilyConversationAgent
			>;
		}
	).CONVERSATIONS;
	const metrics = await runInDurableObject(
		ns.get(ns.idFromName(crypto.randomUUID())),
		async (instance, state) => {
			const sql = state.storage.sql;
			fillJobs(sql);
			Object.defineProperty(instance, "env", {
				configurable: true,
				value: { DB: db, LINE_ALLOWED_GROUP_ID: group },
			});
			let started = () => {};
			const sending = new Promise<void>((resolve) => {
				started = resolve;
			});
			let sent = false;
			const line = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
				started();
				await new Promise((resolve) => setTimeout(resolve, 100));
				sent = true;
				return Response.json({ sentMessages: [{ id: crypto.randomUUID() }] });
			});
			let entered = 0;
			const jobs = WebLibrary.prototype.jobs;
			const listing = vi.spyOn(WebLibrary.prototype, "jobs").mockImplementationOnce(function (
				this: WebLibrary,
				query,
			) {
				entered = Date.now();
				expect(sent).toBe(true);
				return jobs.call(this, query);
			});
			const exec = vi.spyOn(sql, "exec");
			try {
				const reply = instance.receive({
					groupId: group,
					chatType: "group",
					mentioned: true,
					replyToken: "test",
					text: "ツール一覧",
					messageId: "message",
					eventId: "event",
					occurredAt: Date.now(),
					speaker: `U${"a".repeat(32)}`,
				});
				await Promise.race([sending, reply]);
				expect(line).toHaveBeenCalledTimes(1);
				const start = Date.now();
				const [page] = await Promise.all([instance.webJobs({ page: 1 }), reply]);
				const elapsed = entered - start;
				exec.mockClear();
				const again = await instance.webJobs({ page: 1 });
				const calls = exec.mock.calls.length;
				expect(again).toEqual(page);
				const bytes = new TextEncoder().encode(JSON.stringify(page)).length;
				const space = page.jobs[0]?.space?.ref;
				if (!space) throw Error();
				const overview = await instance.webSpaces({ space, page: 1, section: "overview" });
				expect(overview.documents).toHaveLength(3);
				expect(overview.more).toBe(true);
				expect(overview.overview?.events).toHaveLength(10);
				expect(overview.overview?.events[0]).toMatchObject({
					title: "調査9",
					at: 309,
					version: 1,
					revision: page.jobs[0]?.ref,
				});
				const continuation = await instance.webSpaces({ space, page: 2, section: "overview" });
				expect(continuation.overview?.events[0]?.at).toBe(289);
				expect(page.jobs[0]?.history).toHaveLength(1);
				expect(page.jobs[0]?.document).toBeUndefined();
				expect(page.jobs[0]?.last).toBe("");
				expect(page.jobs[1]?.last).toBe("架空の調査結果".repeat(200));
				const published = page.jobs[0]?.published;
				if (!published) throw Error("Missing published edition");
				const detail = await instance.webJobs({
					page: 1,
					document: published.key,
					version: published.version,
					revision: published.ref,
				});
				expect(detail.jobs[0]?.document?.markdown).toBe("架空の調査結果".repeat(200));
				expect(page.jobs).toHaveLength(10);
				expect(page.jobs[0]?.space?.title).toBe("外出");
				expect(page.jobs[0]?.history[0]).toEqual({ at: 309, outcome: "reported" });
				expect(page.jobs[9]?.goal).toBe("調査0");
				sql.exec(
					"INSERT INTO research_jobs(id,thread,goal,query,due,remaining,available,status) VALUES('queued','load','予約','secret',1,1,1,'planned')",
				);
				sql.exec("INSERT INTO job_documents VALUES('queued',NULL,?,1)", crypto.randomUUID());
				const first = await instance.webJobs({ page: 1 });
				expect(first.more).toBe(true);
				expect(first.jobs[0]).toMatchObject({ goal: "予約", status: "scheduled", history: [] });
				expect(first.jobs[0]?.published).toBeUndefined();
				const next = await instance.webJobs({ page: 2 });
				expect(next).toMatchObject({ more: false, jobs: [{ goal: "調査0" }] });
				return { calls, bytes, elapsed };
			} finally {
				line.mockRestore();
				listing.mockRestore();
				exec.mockRestore();
			}
		},
	);
	await annotate(
		`SQL ${metrics.calls}回 / JSON ${metrics.bytes} bytes / ロック待ち ${metrics.elapsed} ms`,
	);
	expect(metrics.calls).toBe(1);
	expect(metrics.bytes).toBeLessThan(26000);
	expect(metrics.elapsed).toBeGreaterThanOrEqual(0);
});

// Even the formerly valid request must now fail closed.
it("only accepts authenticated, same-origin, fixed Browser Run checks and never caches them", async () => {
	const app = createRouter({ getHealth, web: { ...web, verify } });
	const path = "/app/api/assets/check";
	const auth = await headers();
	const request = (body: unknown, extra = {}) =>
		app.request(path, {
			method: "POST",
			headers: {
				...auth,
				"Content-Type": "application/json",
				Origin: "http://localhost",
				"X-Family-Request": "1",
				...extra,
			},
			body: JSON.stringify(body),
		});
	const mode = { mode: "banks" };
	expect((await app.request(path, { method: "POST" })).status).toBe(401);
	expect((await request(mode, await headers("other@example.test"))).status).toBe(403);
	expect((await request(mode, { Origin: "https://other.test" })).status).toBe(404);
	expect((await request(mode, { "X-Family-Request": "" })).status).toBe(404);
	expect((await request({ ...mode, url: "https://other.test" })).status).toBe(404);
	expect((await request({ mode: "login" })).status).toBe(404);
	expect((await request({ ...mode, code: "a".repeat(200) })).status).toBe(404);
	expect((await request({ mode: "demo" })).status).toBe(404);
	const result = await request(mode);
	expect(result.headers.get("Cache-Control")).toContain("no-store");
	expect(result.status).toBe(404);
	expect(await result.text()).not.toContain("paypay");
});
