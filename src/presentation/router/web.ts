import { Hono } from "hono";
import type { listFamilyReminders } from "../../application/reminders/list-family-reminders";

export interface WebDependencies {
	verify(assertion: string): Promise<unknown>;
	list(): ReturnType<typeof listFamilyReminders>;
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
