import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import {
	CalendarLinkError,
	type CalendarSettings,
} from "../../application/ports/calendar-accounts";

const ref = z.uuid();
const local = z.iso.datetime({ local: true, precision: -1 }).refine((v) => v.length === 16);
const action = z.discriminatedUnion("type", [
	z.strictObject({ type: z.literal("link"), ref: z.string().regex(/^[a-f0-9]{64}$/) }),
	z.strictObject({
		type: z.literal("issueCode"),
		name: z
			.string()
			.trim()
			.min(1)
			.max(20)
			.regex(/^[^\r\n]+$/),
	}),
	z.strictObject({ type: z.literal("begin"), provider: z.enum(["google", "edit"]) }),
	z.strictObject({
		type: z.literal("share"),
		ref,
		sharing: z.enum(["off", "private", "busy", "details"]),
		version: z.int().positive(),
	}),
	z.strictObject({ type: z.literal("remove"), ref }),
	z.strictObject({ type: z.literal("unlink") }),
	z.strictObject({ type: z.literal("events"), ref, start: z.iso.date() }),
	z.strictObject({
		type: z.literal("write"),
		ref,
		title: z.string().trim().min(1).max(100),
		start: local,
		end: local,
		event: z
			.string()
			.regex(/^[a-zA-Z0-9_-]{1,1024}$/)
			.optional(),
		etag: z
			.string()
			.regex(/^"[^"\r\n]{1,120}"$/)
			.optional(),
	}),
]);
const cookie = "__Host-calendar-proof";
export type WebContext = { Variables: { owner: string } };
const redirect = (url: string) => new URL("/app/calendar/callback", url).href;

export function calendarRouter(service?: CalendarSettings) {
	return new Hono<WebContext>()
		.get("/api/calendar", async (c) => {
			const owner = c.get("owner");
			if (!owner || !service) return c.json({ error: "forbidden" }, 403);
			try {
				return c.json(await service.settings(owner), 200);
			} catch {
				return c.json({ error: "unavailable" }, 503);
			}
		})
		.post("/api/calendar", async (c) => {
			const owner = c.get("owner");
			if (
				!owner ||
				!service ||
				c.req.header("Origin") !== new URL(c.req.url).origin ||
				c.req.header("Content-Type") !== "application/json" ||
				c.req.header("X-Calendar-Request") !== "1"
			)
				return c.json({ error: "forbidden" }, 403);
			const parsed = action.safeParse(await c.req.json().catch(() => null));
			if (!parsed.success) return c.json({ error: "invalid" }, 400);
			const a = parsed.data;
			try {
				switch (a.type) {
					case "link":
						await service.link(owner, a.ref);
						break;
					case "issueCode":
						await service.issueCode(owner, a.name);
						break;
					case "begin": {
						const { url, verifier } = await service.begin(owner, a.provider, redirect(c.req.url));
						setCookie(c, cookie, verifier, {
							path: "/",
							httpOnly: true,
							secure: true,
							sameSite: "Lax",
							maxAge: 600,
						});
						return c.json({ url }, 200);
					}
					case "events":
						return c.json(await service.events(owner, a.ref, a.start), 200);
					case "share":
						await service.share(owner, a.ref, a.sharing, a.version);
						break;
					case "remove":
						await service.remove(owner, a.ref);
						break;
					case "unlink":
						await service.unlink(owner);
						break;
					case "write":
						if (a.end <= a.start || !!a.event !== !!a.etag)
							return c.json({ error: "invalid" }, 400);
						await service.write(owner, a);
						break;
				}
				return c.json({ ok: true }, 200);
			} catch {
				return c.json({ error: "unavailable" }, 409);
			}
		})
		.get("/calendar/callback", async (c) => {
			const owner = c.get("owner");
			const { code, state, error } = c.req.query();
			const verifier = getCookie(c, cookie);
			const back = "/app/?view=calendar";
			if (!service || !owner) return c.redirect(`${back}#failed`, 303);
			if (error === "access_denied") return c.redirect(`${back}#failed-denied`, 303);
			if (error) return c.redirect(`${back}#failed`, 303);
			if (!code || !state || !verifier) return c.redirect(`${back}#failed-session`, 303);
			try {
				await service.finish(owner, state, verifier, redirect(c.req.url), code);
				deleteCookie(c, cookie, { path: "/", secure: true });
				return c.redirect(`${back}#linked`, 303);
			} catch (failure) {
				const suffix = failure instanceof CalendarLinkError ? `-${failure.reason}` : "";
				return c.redirect(`${back}#failed${suffix}`, 303);
			}
		});
}
