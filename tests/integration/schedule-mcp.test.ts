import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";
import { beforeAll, beforeEach, expect, it } from "vitest";
import reminders from "../../migrations/0003_reminders.sql?raw";
import calendar from "../../migrations/0006_calendar_reminders.sql?raw";
import profiles from "../../migrations/0007_family_profiles.sql?raw";
import tasks from "../../migrations/0009_family_tasks.sql?raw";
import accounts from "../../migrations/0010_private_balances.sql?raw";
import eventTimeMigration from "../../migrations/0011_reminder_event_time.sql?raw";
import assets from "../../migrations/0016_assets.sql?raw";
import moneytreeMigration from "../../migrations/0019_moneytree.sql?raw";
import moneytreeIdMigration from "../../migrations/0020_moneytree_account_id.sql?raw";
import balanceVersion from "../../migrations/0021_balance_account_version.sql?raw";
import weeklySettings from "../../migrations/0022_weekly_asset_suggestions.sql?raw";
import { getHealth } from "../../src/application/health/get-health";
import { manageReminders } from "../../src/application/reminders/manage-reminders";
import { manageTasks } from "../../src/application/tasks/manage-tasks";
import { assetPanel } from "../../src/bootstrap/assets";
import type { FamilyConversationAgent } from "../../src/bootstrap/family-conversation-agent";
import { createMcp } from "../../src/bootstrap/mcp";
import { mcpMembers } from "../../src/bootstrap/mcp-members";
import { createMcpAuthenticator } from "../../src/infrastructure/auth/mcp-oauth";
import { createFamilyTasks } from "../../src/infrastructure/persistence/d1/family-tasks";
import { createReminderRepository } from "../../src/infrastructure/persistence/d1/reminders";
import { familyServer } from "../../src/presentation/mcp/contract";
import { registerResearch } from "../../src/presentation/mcp/jobs";
import { registerSchedules } from "../../src/presentation/mcp/schedules";
import { createRouter } from "../../src/presentation/router/create-router";

const { DB: db, CONVERSATIONS: ns } = env as unknown as {
	DB: D1Database;
	CONVERSATIONS: DurableObjectNamespace<FamilyConversationAgent>;
};
const group = `C${"1".repeat(32)}`;
const actor = `U${"2".repeat(32)}`;
const other = `U${"3".repeat(32)}`;
const resource = "https://schedule.example.test/mcp";
const at = `${new Date(Date.now() + 86400000 + 9 * 3600000).toISOString().slice(0, 16)}:00+09:00`;
const entry = { title: "架空の当番", kind: "weekly" as const, at };
const repo = createReminderRepository(db);
const taskRepo = createFamilyTasks(db);
let jwtKey: Awaited<ReturnType<typeof generateKeyPair>>;
let jwks: ReturnType<typeof createLocalJWKSet>;
import collections from "../../migrations/0008_family_lists.sql?raw";
import familySettings from "../../migrations/0015_family_briefings.sql?raw";
import assetSettings from "../../migrations/0017_family_asset_settings.sql?raw";
beforeAll(async () => {
	jwtKey = await generateKeyPair("RS256", { extractable: true });
	jwks = createLocalJWKSet({
		keys: [{ ...(await exportJWK(jwtKey.publicKey)), kid: "schedule-test", alg: "RS256" }],
	});
	await db.exec(familySettings.replaceAll("\n", " "));
	await db.exec(assetSettings.replaceAll("\n", " "));
	await db.exec(weeklySettings);
	for (const sql of [
		collections,
		reminders,
		calendar,
		eventTimeMigration,
		profiles,
		tasks,
		accounts,
		assets,
		moneytreeMigration,
		moneytreeIdMigration,
		balanceVersion,
	])
		await db.exec(sql.replace(/--[^\n]*/g, "").replace(/\n/g, " "));
});
beforeEach(async () => {
	for (const table of ["reminders", "family_task_state", "family_task_events", "family_profiles"])
		await db.exec(`DELETE FROM ${table}`);
	await db
		.prepare("INSERT INTO family_profiles(group_id,speaker,names_json) VALUES(?,?,?)")
		.bind(group, other, JSON.stringify(["架空B"]))
		.run();
});
async function connect({ linked = true, research = false, member = actor, multi = false } = {}) {
	const bindings = {
		DB: db,
		CONVERSATIONS: ns,
		LINE_ALLOWED_GROUP_ID: group,
		...(research
			? {
					TAVILY_API_KEY: "fake",
					LINE_CHANNEL_ACCESS_TOKEN: "fake",
					AI: {},
					AI_GATEWAY_ID: "fake",
					JOBS_QUEUE: {},
				}
			: {}),
		MCP_RESOURCE: resource,
		MCP_ACCESS_TEAM: "example",
		MCP_ACCESS_AUD: "fake",
		MCP_ACCESS_EMAIL: "fake@example.test",
		MCP_LINE_USER_ID: linked ? actor : "",
		...(multi
			? {
					MCP_ACCESS_MEMBERS: JSON.stringify([
						{ email: "one@example.test", line_user_id: actor },
						{ email: "two@example.test", line_user_id: other },
						{ email: "unlinked@example.test" },
					]),
				}
			: {}),
	};
	const stub = ns.get(ns.idFromName(group));
	await runInDurableObject(stub, async (instance) => {
		Object.defineProperty(instance, "env", { configurable: true, value: bindings });
	});
	const mcp = createMcp(bindings);
	if (!mcp) throw Error("not configured");
	const access = mcpMembers(bindings);
	if (!access) throw Error("invalid fixture");
	const issuer = "https://example.cloudflareaccess.com";
	const memberEmail = multi
		? member === actor
			? "one@example.test"
			: member === other
				? "two@example.test"
				: "unlinked@example.test"
		: "fake@example.test";
	const assertion = await new SignJWT({ email: memberEmail })
		.setProtectedHeader({ alg: "RS256", kid: "schedule-test" })
		.setIssuer(issuer)
		.setAudience("fake")
		.setSubject(`test-${member}`)
		.setIssuedAt()
		.setExpirationTime("5m")
		.sign(jwtKey.privateKey);
	const router = createRouter({
		getHealth,
		mcp: {
			...mcp,
			authenticate: createMcpAuthenticator(
				{ issuer, audience: "fake", members: access.members },
				jwks,
			),
		},
	});
	expect((await router.request(resource)).status).toBe(401);
	const client = new Client({ name: "test", version: "1" });
	await client.connect(
		new StreamableHTTPClientTransport(new URL(resource), {
			requestInit: { headers: { "Cf-Access-Jwt-Assertion": assertion } },
			fetch: async (url, init) => router.fetch(new Request(url, init)),
		}),
	);
	return client;
}
async function call(
	c: Client,
	name: string,
	args: Record<string, unknown> = {},
	rejection?: string,
) {
	const result = await c.callTool({ name, arguments: args });
	if (rejection) {
		expect(result.isError).toBe(true);
		expect(result.structuredContent).toMatchObject({ ok: false, status: "error", code: rejection });
	} else {
		expect(result.isError).not.toBe(true);
		expect(result.structuredContent).toMatchObject({ ok: true, status: "success" });
	}
	return (result.content as { text: string }[])[0]?.text ?? "";
}
it("keeps existing schedules installations operational without adding financial tools", async () => {
	// Check the schedule module in isolation. The authenticated Worker composes both sets below.
	const server = familyServer();
	registerSchedules(server, async (command) => ({ ok: true, text: command.type }), true);
	registerResearch(server, async (command) => ({ type: command.type }));
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
	const c = new Client({ name: "test", version: "1" });
	await server.connect(serverTransport);
	await c.connect(clientTransport);
	try {
		const names = (await c.listTools()).tools.map((t) => t.name);
		expect(names).toEqual(
			expect.arrayContaining(["list_tasks", "create_reminder", "list_threads"]),
		);
		expect(names).not.toContain("list_accounts");
		expect(names).not.toContain("record_balance");
		expect(await call(c, "list_reminders")).toBe("reminders");
		expect(JSON.parse(await call(c, "list_threads"))).toEqual({ type: "list_threads" });
	} finally {
		await c.close();
	}
});
it("only exposes the two schedule lists in read-only mode and excludes private tools", async () => {
	const c = await connect();
	try {
		const tools = (await c.listTools()).tools;
		// Clients use annotations to distinguish reads from changes on the same connection.
		expect(tools.filter((t) => t.annotations?.readOnlyHint).map((t) => t.name)).toEqual([
			"list_tasks",
			"list_reminders",
			"list_threads",
			"get_thread",
			"list_agent_jobs",
			"list_collections",
			"get_garbage_schedule",
			"list_spaces",
			"read_saved_document",
			"list_accounts",
			"list_balance_history",
			"get_balance_summary",
		]);
		expect(tools.find((t) => t.name === "create_reminder")?.annotations?.readOnlyHint).toBe(false);
		expect(
			(
				await c.callTool({
					name: "create_reminder",
					arguments: { ...entry, key: "foreign_group", group: "other" },
				})
			).isError,
		).toBe(true);
		expect((await c.callTool({ name: "list_tasks", arguments: { group: "other" } })).isError).toBe(
			true,
		);
		expect(await repo.list(group)).toEqual([]);
	} finally {
		await c.close();
	}
});
it("shares LINE reminders, checks versions, and leaves scheduled delivery to the same repository", async () => {
	await manageReminders(repo, group, "line-item", { action: "create", ...entry }, Date.now());
	await manageReminders(
		repo,
		"other",
		"hidden",
		{ action: "create", ...entry, title: "非表示" },
		Date.now(),
	);
	const c = await connect();
	try {
		const list = await call(c, "list_reminders");
		expect(list).toContain("line-item");
		expect(list).not.toContain("非表示");
		const target = { id: "line-item", version: 1 };
		expect(
			await call(c, "update_reminder", { ...entry, ...target, key: "edit-item", title: "変更後" }),
		).toContain("変更しました");
		expect(
			await call(c, "change_reminder", { ...target, key: "old-item", op: "delete" }, "stale"),
		).toContain("状態が変わりました");
		const args = { ...entry, key: "new-item" };
		await call(c, "create_reminder", args);
		await call(c, "create_reminder", args);
		expect(
			(await c.callTool({ name: "create_reminder", arguments: { ...args, title: "架空の別件" } }))
				.structuredContent,
		).toMatchObject({ ok: false, code: "conflict" });
		expect(
			(await c.callTool({ name: "list_reminders", arguments: {} })).structuredContent,
		).toMatchObject({ ok: true });
		expect(await repo.due(group, Date.parse(at))).toHaveLength(2);
		expect(await manageReminders(repo, group, "list", { action: "list" }, Date.now())).toContain(
			"変更後",
		);
		for (const [i, op] of ["pause", "resume", "delete"].entries())
			await call(c, "change_reminder", { ...target, key: `change-key-${i}`, version: 2 + i, op });
		expect((await repo.list(group)).map((r) => r.title)).toEqual([entry.title]);
	} finally {
		await c.close();
	}
});
it("shares assigned tasks and completes only the linked user's specified occurrence", async () => {
	const c = await connect();
	try {
		const args = { ...entry, key: "shared-task", names: ["自分", "架空B"] };
		expect(await call(c, "create_task", args)).toContain("登録しました");
		await call(c, "create_task", args);
		const state = await taskRepo.load(group);
		expect(state.tasks).toHaveLength(1);
		const list = await call(c, "list_tasks");
		expect(list).toContain("架空B");
		expect(list).not.toContain(actor);
		expect(list).not.toContain(other);
		const { structuredContent } = await c.callTool({ name: "list_tasks", arguments: {} });
		expect(JSON.stringify(structuredContent)).not.toContain(actor);
		expect(JSON.stringify(structuredContent)).not.toContain(other);
		expect(structuredContent).toMatchObject({
			data: {
				version: state.version,
				rows: [
					{
						id: state.tasks[0]?.id,
						pending: expect.arrayContaining([
							expect.objectContaining({ due: at.slice(0, 16).replace("T", " ") }),
						]),
					},
				],
			},
		});

		const target = { id: state.tasks[0]?.id, version: state.version };
		const due = at.slice(0, 16).replace("T", " ");
		expect(
			await call(
				c,
				"complete_task",
				{ ...target, key: "incorrect", due: "2001-01-01 12:00" },
				"unresolved",
			),
		).toContain("ありません");
		expect(await call(c, "complete_task", { ...target, key: "done-task", due })).toContain(
			"残り: 架空B",
		);
		const updated = await taskRepo.load(group);
		expect(updated.tasks[0]?.occurrences.map((o) => o.doneAt === null)).toEqual([false, true]);
		expect(
			await call(c, "change_task", { ...target, key: "stale-task", op: "delete" }, "stale"),
		).toContain("更新されました");
		await manageTasks(
			taskRepo,
			group,
			"line-complete",
			{ op: "complete", id: String(target.id) },
			other,
			[],
			Date.now(),
		);
		expect(await call(c, "list_tasks")).toContain("現在の未完了分はありません");
		const current = await taskRepo.load(group);
		await call(c, "change_task", {
			...target,
			key: "pause-task",
			version: current.version,
			op: "pause",
		});
		expect((await taskRepo.load(group)).tasks[0]?.status).toBe("paused");
	} finally {
		await c.close();
	}
});
it("separates self assignment, completion and operation keys for two MCP clients", async () => {
	const a = await connect({ multi: true });
	const b = await connect({ multi: true, member: other });
	const unlinked = await connect({ multi: true, linked: false, member: "unlinked" });
	try {
		await call(a, "create_task", { ...entry, names: ["自分", "架空B"], key: "both-assigned" });
		await call(b, "create_task", { ...entry, names: ["自分"], key: "only-second" });
		const state = await taskRepo.load(group);
		expect(state.tasks.map((task) => task.members.map((member) => member.speaker))).toEqual([
			[actor, other],
			[other],
		]);
		const due = at.slice(0, 16).replace("T", " ");
		await call(
			a,
			"complete_task",
			{ id: state.tasks[1]?.id, version: state.version, key: "not-mine", due },
			"unresolved",
		);
		await call(a, "complete_task", {
			id: state.tasks[0]?.id,
			version: state.version,
			key: "same-operation-key",
			due,
		});
		const updated = await taskRepo.load(group);
		expect(updated.tasks[0]?.occurrences.map((o) => o.doneAt === null)).toEqual([false, true]);
		await call(b, "complete_task", {
			id: updated.tasks[0]?.id,
			version: updated.version,
			key: "same-operation-key",
			due,
		});
		expect(
			(await taskRepo.load(group)).tasks[0]?.occurrences.map((o) => o.doneAt === null),
		).toEqual([false, false]);
		expect((await unlinked.listTools()).tools.map((tool) => tool.name)).not.toContain(
			"complete_task",
		);
		await call(
			unlinked,
			"create_task",
			{ ...entry, names: ["自分"], key: "unlinked-self" },
			"unresolved",
		);
	} finally {
		await a.close();
		await b.close();
		await unlinked.close();
	}
});

it("requires a linked LINE identity for self and completion, and rejects ambiguous names", async () => {
	const c = await connect({ linked: false });
	try {
		expect((await c.listTools()).tools.map((t) => t.name)).not.toContain("complete_task");
		await db
			.prepare("INSERT INTO family_profiles(group_id,speaker,names_json) VALUES(?,?,?)")
			.bind(group, actor, JSON.stringify(["架空B"]))
			.run();
		for (const name of ["自分", "架空B", "不明"])
			expect(
				await call(
					c,
					"create_task",
					{ ...entry, names: [name], key: "unknown-task" },
					"unresolved",
				),
			).toContain("特定できません");
		expect((await taskRepo.load(group)).tasks).toHaveLength(0);
	} finally {
		await c.close();
	}
});

it("publishes portable tool schemas and still rejects control and format characters before creating jobs", async () => {
	const c = await connect({ linked: false, research: true });
	try {
		const { tools } = await c.listTools();
		expect(tools.map((t) => t.name)).toEqual(
			expect.arrayContaining(["plan_job", "create_agent_job", "sync_moneytree_balances"]),
		);
		expect(tools.map((t) => t.name).sort()).toEqual([
			"cancel_agent_job",
			"change_reminder",
			"change_task",
			"create_account",
			"create_agent_job",
			"create_reminder",
			"create_task",
			"get_balance_summary",
			"get_garbage_schedule",
			"get_thread",
			"list_accounts",
			"list_agent_jobs",
			"list_balance_history",
			"list_collections",
			"list_reminders",
			"list_spaces",
			"list_tasks",
			"list_threads",
			"manage_collection",
			"plan_job",
			"propose_moneytree_household",
			"read_saved_document",
			"record_balance",
			"set_moneytree_link",
			"sync_moneytree_balances",
			"update_reminder",
		]);
		for (const tool of tools) {
			expect(tool.inputSchema.type).toBe("object");
			expect(tool._meta?.securitySchemes).toEqual([{ type: "oauth2" }]);
			expect(tool.annotations?.readOnlyHint).toBe(/^(list_|get_|read_)/.test(tool.name));
		}
		for (const tool of tools) {
			expect(JSON.stringify(tool.inputSchema), tool.name).not.toMatch(/\\[pP]\{/);
		}
		const base = { goal: "架空の依頼", key: "portable_schema_01" };
		const planned = await c.callTool({
			name: "plan_job",
			arguments: { ...base, steps: [{ kind: "search", query: "テス\u200Bト" }] },
		});
		expect(planned.isError).toBe(true);
		const scheduled = await c.callTool({
			name: "create_agent_job",
			arguments: { ...base, at, query: "テス\u0001ト", days: 1 },
		});
		expect(scheduled.isError).toBe(true);
		expect(JSON.parse(await call(c, "list_threads", { query: base.goal }))).toEqual([]);
	} finally {
		await c.close();
	}
});

it("requires opt-in and write permission for research and shares only thread summaries and job projections", async () => {
	const reader = await connect();
	try {
		const tools = (await reader.listTools()).tools;
		const names = tools.filter((t) => t.annotations?.readOnlyHint).map((t) => t.name);
		expect(names).toContain("list_threads");
		expect(names).toContain("get_thread");
		expect(names).toContain("list_agent_jobs");
		expect(names).not.toContain("create_agent_job");
		expect(names).not.toContain("plan_job");
		expect(names).not.toContain("cancel_agent_job");
		expect(tools.filter((t) => t.annotations?.readOnlyHint === false).map((t) => t.name)).toEqual(
			expect.arrayContaining(["create_agent_job", "plan_job", "cancel_agent_job"]),
		);
		expect(
			(
				await reader.callTool({
					name: "create_agent_job",
					arguments: { goal: "架空の催し", query: "催し", days: 1, at, key: "no_search_config" },
				})
			).isError,
		).toBe(true);
	} finally {
		await reader.close();
	}
	const c = await connect({ research: true });
	try {
		const request = {
			goal: "架空の公園の開園情報",
			query: "架空の検索語",
			days: 3,
			at,
			key: "research_001",
		};
		const created = JSON.parse(await call(c, "create_agent_job", request));
		expect(JSON.parse(await call(c, "create_agent_job", request))).toEqual(created);
		expect(
			(await c.callTool({ name: "create_agent_job", arguments: { ...request, days: 1 } })).isError,
		).toBe(true);
		expect(
			(
				await c.callTool({
					name: "create_agent_job",
					arguments: { ...request, key: "research_002", thread: crypto.randomUUID() },
				})
			).isError,
		).toBe(true);
		expect(
			(await c.callTool({ name: "list_threads", arguments: { group: "other" } })).isError,
		).toBe(true);
		const topics = JSON.parse(await call(c, "list_threads", { query: "架空の公園" }));
		expect(topics).toHaveLength(1);
		expect(topics[0].id).toBe(created.thread);
		const topic = JSON.parse(await call(c, "get_thread", { id: created.thread }));
		expect(topic.jobs).toHaveLength(1);
		expect(JSON.stringify(topic)).not.toMatch(/source|pending|架空の検索語|research_001/);
		const jobs = JSON.parse(await call(c, "list_agent_jobs", { thread: created.thread }));
		expect(jobs[0].id).toBe(created.id);
		expect(
			(
				await c.callTool({
					name: "cancel_agent_job",
					arguments: { id: created.id, version: jobs[0].version + 1 },
				})
			).isError,
		).toBe(true);
		expect(
			JSON.parse(await call(c, "cancel_agent_job", { id: created.id, version: jobs[0].version })),
		).toEqual({ cancelled: true });
		expect(JSON.parse(await call(c, "list_agent_jobs"))[0].status).toBe("cancelled");
		const workflow = {
			goal: "架空の資料",
			steps: [
				{ kind: "lists" },
				{ kind: "ask", question: "曜日は？", choices: ["土曜", "日曜"] },
				{ kind: "decide", purpose: "必要なら予定を確認", options: ["tasks", "reminders"] },
			],
			thread: created.thread,
			key: "document_001",
			space: "架空の保存先",
		};
		const document = JSON.parse(await call(c, "plan_job", workflow));
		expect(document.thread).toBe(created.thread);
		expect(JSON.parse(await call(c, "list_spaces")).items).toContainEqual(
			expect.objectContaining({ title: "架空の保存先", pending: 1 }),
		);
		expect(
			(await c.callTool({ name: "plan_job", arguments: { ...workflow, space: "別の保存先" } }))
				.isError,
		).toBe(true);
		expect(JSON.parse(await call(c, "plan_job", workflow))).toEqual(document);
		expect(
			(
				await c.callTool({
					name: "plan_job",
					arguments: { ...workflow, update: { key: crypto.randomUUID(), version: 1 } },
				})
			).isError,
		).toBe(true);
	} finally {
		await c.close();
	}
});

it("records an unclassified liability in the combined MCP and shows the same net amount on Web", async () => {
	const c = await connect({ linked: false });
	try {
		const {
			data: { id },
		} = JSON.parse(await call(c, "create_account", { display_name: "架空負債" }));
		await call(c, "record_balance", {
			account_id: id,
			balance_yen: -240,
			as_of: "2020-01-01T00:00:00Z",
			idempotency_key: "example-liability",
		});
		expect(JSON.parse(await call(c, "get_balance_summary")).data.total_yen).toBe("-240");
		const view = await assetPanel(db, group).load();
		expect(view.summary.liability).toBe("240");
		expect(view.summary.trend[0]?.net).toBe("-240");
	} finally {
		await c.close();
	}
});
it("shares list versions and checks the approved target before changing a collection", async () => {
	const c = await connect();
	try {
		const create = { op: "create", name: "架空の公園", version: 0 };
		await call(c, "manage_collection", create);
		const state = JSON.parse(await call(c, "list_collections"));
		expect(state.version).toBe(1);
		const remove = { op: "delete", listId: state.lists[0].id, version: 1 };
		const replay = await c.callTool({ name: "manage_collection", arguments: create });
		expect(replay.isError).toBe(false);
		expect(replay.structuredContent).toMatchObject({ data: { version: 1, replayed: true } });
		for (const args of [
			{ ...create, name: "別の公園" },
			remove,
			{ ...remove, confirmedName: "違う名前" },
		]) {
			expect((await c.callTool({ name: "manage_collection", arguments: args })).isError).toBe(true);
		}
		await call(c, "manage_collection", { ...remove, confirmedName: create.name });
		expect(await call(c, "manage_collection", { ...remove, confirmedName: create.name })).toContain(
			"反映済み",
		);
		expect(
			(
				await c.callTool({
					name: "manage_collection",
					arguments: { ...remove, confirmedName: "別の公園" },
				})
			).isError,
		).toBe(true);
		expect(JSON.parse(await call(c, "list_collections"))).toEqual({ version: 2, lists: [] });
	} finally {
		await c.close();
	}
});
