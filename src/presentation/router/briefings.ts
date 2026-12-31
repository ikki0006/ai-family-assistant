import { Hono } from "hono";
import { z } from "zod";
import type { BriefingPanel } from "../../application/ports/briefings";
import { changeSettings } from "../../application/proactive/preferences";
import { homeFields } from "../home";
import type { WebContext } from "./calendar";
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5][05]$/);
const preferences = z
	.strictObject({
		version: z.int().nonnegative(),
		...homeFields,
		locationVersion: z.int().nonnegative().optional(),
		autoImprove: z.boolean().optional(),
		assetReminder: z.boolean().default(false),
		morning: z.boolean(),
		morningAt: time,
		evening: z.boolean(),
		eveningAt: time,
		preparation: z.boolean(),
		weather: z.enum(["off", "tokyo", "saitama", "chiba", "yokohama"]).optional(),
		conversations: z.boolean(),
		level: z.enum(["quiet", "standard", "active"]),
		limit: z.int().min(0).max(5),
		quietFrom: time,
		quietTo: time,
	})
	.refine((p) => !p.morning || !p.evening || p.morningAt !== p.eveningAt);

export type BriefingInput = z.output<typeof preferences>;

export function briefingRouter(service?: BriefingPanel) {
	return new Hono<WebContext>()
		.get("/api/briefings/rules", async (c) => {
			if (!service || !c.get("owner")) return c.json({ error: "forbidden" }, 403);
			return c.json(await service.memoryRules(), 200);
		})
		.get("/api/briefings", async (c) => {
			if (!service || !c.get("owner")) return c.json({ error: "forbidden" }, 403);
			return c.json({ settings: await service.load(), stats: await service.stats() }, 200);
		})
		.post("/api/briefings", async (c) => {
			if (
				!service ||
				!c.get("owner") ||
				c.req.header("Origin") !== new URL(c.req.url).origin ||
				c.req.header("Content-Type") !== "application/json" ||
				c.req.header("X-Family-Request") !== "1"
			)
				return c.json({ error: "forbidden" }, 403);
			const value = preferences.safeParse(await c.req.json().catch(() => null));
			if (!value.success) return c.json({ error: "invalid" }, 400);
			if (!(await changeSettings(service, value.data.version, value.data)))
				return c.json({ error: "conflict" }, 409);
			return c.json({ ok: true }, 200);
		});
}
