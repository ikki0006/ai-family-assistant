import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { beforeAll, beforeEach, expect, it } from "vitest";
import reminders from "../../migrations/0003_reminders.sql?raw";
import calendar from "../../migrations/0006_calendar_reminders.sql?raw";
import profiles from "../../migrations/0007_family_profiles.sql?raw";
import tasks from "../../migrations/0009_family_tasks.sql?raw";
import eventTimeMigration from "../../migrations/0011_reminder_event_time.sql?raw";
import { getHealth } from "../../src/application/health/get-health";
import { manageReminders } from "../../src/application/reminders/manage-reminders";
import { manageTasks } from "../../src/application/tasks/manage-tasks";
import type { FamilyConversationAgent } from "../../src/bootstrap/family-conversation-agent";
import { createMcp } from "../../src/bootstrap/mcp";
import { createFamilyTasks } from "../../src/infrastructure/persistence/d1/family-tasks";
import { createReminderRepository } from "../../src/infrastructure/persistence/d1/reminders";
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
beforeAll(async () => {
	for (const sql of [reminders, calendar, eventTimeMigration, profiles, tasks])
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
async function connect(write = true, linked = true) {
	const bindings = {
		DB: db,
		CONVERSATIONS: ns,
		LINE_ALLOWED_GROUP_ID: group,
		MCP_MODE: "schedules",
		MCP_RESOURCE: resource,
		MCP_ACCESS_TEAM: "example",
		MCP_ACCESS_AUD: "fake",
		MCP_ACCESS_EMAIL: "fake@example.test",
		MCP_ALLOW_WRITE: String(write),
		MCP_LINE_USER_ID: linked ? actor : "",
	};
	const stub = ns.get(ns.idFromName(group));
	await runInDurableObject(stub, async (instance) => {
		Object.defineProperty(instance, "env", { configurable: true, value: bindings });
	});
	const mcp = createMcp(bindings);
	if (!mcp) throw Error("not configured");
	const router = createRouter({
		getHealth,
		mcp: { ...mcp, authenticate: async () => ({ owner: "test" }) },
	});
	expect((await router.request(resource)).status).toBe(401);
	const client = new Client({ name: "test", version: "1" });
	await client.connect(
		new StreamableHTTPClientTransport(new URL(resource), {
			requestInit: { headers: { "Cf-Access-Jwt-Assertion": "fixture" } },
			fetch: async (url, init) => router.fetch(new Request(url, init)),
		}),
	);
	return client;
}
async function call(c: Client, name: string, args: Record<string, unknown> = {}) {
	const result = await c.callTool({ name, arguments: args });
	expect(result.isError).not.toBe(true);
	return (result.content as { text: string }[])[0]?.text ?? "";
}
it("only exposes the two schedule lists in read-only mode and excludes private tools", async () => {
	const c = await connect(false);
	try {
		expect((await c.listTools()).tools.map((t) => t.name)).toEqual([
			"list_tasks",
			"list_reminders",
		]);
		expect(
			(await c.callTool({ name: "create_reminder", arguments: { ...entry, key: "readonly" } }))
				.isError,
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
			await call(c, "change_reminder", { ...target, key: "old-item", op: "delete" }),
		).toContain("状態が変わりました");
		const args = { ...entry, key: "new-item" };
		await call(c, "create_reminder", args);
		await call(c, "create_reminder", args);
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
		const target = { id: state.tasks[0]?.id, version: state.version };
		const due = at.slice(0, 16).replace("T", " ");
		expect(
			await call(c, "complete_task", { ...target, key: "incorrect", due: "2001-01-01 12:00" }),
		).toContain("ありません");
		expect(await call(c, "complete_task", { ...target, key: "done-task", due })).toContain(
			"残り: 架空B",
		);
		const updated = await taskRepo.load(group);
		expect(updated.tasks[0]?.occurrences.map((o) => o.doneAt === null)).toEqual([false, true]);
		expect(await call(c, "change_task", { ...target, key: "stale-task", op: "delete" })).toContain(
			"更新されました",
		);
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
it("requires a linked LINE identity for self and completion, and rejects ambiguous names", async () => {
	const c = await connect(true, false);
	try {
		expect((await c.listTools()).tools.map((t) => t.name)).not.toContain("complete_task");
		await db
			.prepare("INSERT INTO family_profiles(group_id,speaker,names_json) VALUES(?,?,?)")
			.bind(group, actor, JSON.stringify(["架空B"]))
			.run();
		for (const name of ["自分", "架空B", "不明"])
			expect(
				await call(c, "create_task", { ...entry, names: [name], key: "unknown-task" }),
			).toContain("特定できません");
		expect((await taskRepo.load(group)).tasks).toHaveLength(0);
	} finally {
		await c.close();
	}
});
