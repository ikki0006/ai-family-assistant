import { Hono } from "hono";
import type { listFamilyReminders } from "../../application/reminders/list-family-reminders";
import type {
	familyCollections,
	familyLists,
	familyTasks,
} from "../../application/schedules/family-overview";

export interface WebDependencies {
	jobs(document?: string): Promise<import("../../application/jobs/overview").ResearchOverview[]>;
	verify(assertion: string): Promise<unknown>;
	list(): ReturnType<typeof listFamilyReminders>;
	recurring(): ReturnType<typeof listFamilyReminders>;
	tasks(): ReturnType<typeof familyTasks>;
	lists(): ReturnType<typeof familyLists>;
	collections(): ReturnType<typeof familyCollections>;
	asset(url: string): Promise<Response>;
}

export function webRouter(web?: WebDependencies) {
	return new Hono()
		.use("*", async (c, next) => {
			await next();
			c.header("Cache-Control", "private, no-store");
			c.header("X-Content-Type-Options", "nosniff");
			c.header("Referrer-Policy", "no-referrer");
			c.header(
				"Content-Security-Policy",
				"default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
			);
		})
		.use("*", async (c, next) => {
			if (!web) return c.text("Webの利用設定が完了していません。", 503);
			const token = c.req.header("Cf-Access-Jwt-Assertion");
			if (!token) return c.text("ログインが必要です。", 401);
			try {
				await web.verify(token);
			} catch {
				return c.text("アクセス権を確認できません。", 403);
			}
			await next();
		})
		.get("/api/reminders", async (c) => {
			if (!web) return c.json({ error: "unavailable" }, 503);
			return c.json({ reminders: await web.list() }, 200);
		})
		.get("/api/recurring", async (c) => {
			if (!web) return c.json({ error: "unavailable" }, 503);
			return c.json({ recurring: await web.recurring() }, 200);
		})
		.get("/api/jobs", async (c) => {
			if (!web) return c.json({ error: "unavailable" }, 503);
			const key = c.req.header("X-Family-Document");
			return c.json(
				{ jobs: await web.jobs(key && /^[a-f0-9-]{36}$/.test(key) ? key : undefined) },
				200,
			);
		})
		.get("/api/report", async (c) => {
			if (!web) return c.json({ error: "unavailable" }, 503);
			const key = c.req.header("X-Family-Document");
			if (!key || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(key))
				return c.json({ error: "invalid_document" }, 400);
			const [latest] = await web.jobs(key);
			if (latest?.document?.key !== key) return c.json({ error: "not_found" }, 404);
			const { version, markdown } = latest.document;
			return c.json({ goal: latest.goal, checked: latest.checked, version, markdown }, 200);
		})
		.get("/api/tasks", async (c) => {
			if (!web) return c.json({ error: "unavailable" }, 503);
			return c.json({ tasks: await web.tasks() }, 200);
		})
		.get("/api/lists", async (c) => {
			if (!web) return c.json({ error: "unavailable" }, 503);
			return c.json({ lists: await web.lists() }, 200);
		})
		.get("/api/collections", async (c) => {
			if (!web) return c.json({ error: "unavailable" }, 503);
			return c.json({ collections: await web.collections() }, 200);
		})
		.get("*", async (c) => {
			const url = new URL(c.req.url);
			if (!web) return c.notFound();
			if (url.pathname === "/app" || url.pathname === "/app/") url.pathname = "/app/index.html";
			else if (!/^\/app\/assets\/[\w.-]+\.(js|css|svg|webp)$/.test(url.pathname))
				return c.notFound();
			url.search = "";
			return web.asset(url.href);
		});
}

export type WebApi = ReturnType<typeof webRouter>;
