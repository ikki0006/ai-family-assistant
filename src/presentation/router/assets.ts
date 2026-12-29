import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import type { AssetPanel } from "../../application/ports/assets";
import { categories, liquidity, plans } from "../../domain/assets/value";
import type { WebContext } from "./calendar";
const label = { category: z.enum(categories), plan: z.enum(plans), liquid: z.enum(liquidity) };
const name = z
	.string()
	.trim()
	.max(80)
	.refine((x) => !/[\r\n]/.test(x));
const profile = z.strictObject({ ...label, bank: name, holder: name, included: z.boolean() });
const target = { id: z.uuid(), version: z.int().nonnegative(), head: z.int().nonnegative() };
const at = z.iso.datetime({ precision: 3 });
const fx = z.strictObject({
	usd: z.string().regex(/^\d{1,15}(\.\d{1,2})?$/),
	rate: z
		.string()
		.regex(/^\d{1,6}(\.\d{1,6})?$/)
		.refine((x) => Number(x) > 0),
	at,
});
const details = z.strictObject({
	parts: z
		.array(z.strictObject({ ...label, yen: z.int() }))
		.min(1)
		.max(40),
	fx: fx.nullable(),
});
const command = z.discriminatedUnion("type", [
	z.strictObject({
		type: z.literal("settings"),
		version: z.int().nonnegative(),
		report: z.boolean(),
		goal: z
			.strictObject({
				yen: z.int().positive(),
				month: z.string().regex(/^[1-9]\d{3}-(0[1-9]|1[0-2])$/),
			})
			.nullable(),
	}),
	z.strictObject({ type: z.literal("create"), id: z.uuid(), name: name.min(1), profile }),
	z.strictObject({ type: z.literal("profile"), ...target, profile }),
	z.strictObject({
		type: z.literal("record"),
		...target,
		key: z.uuid(),
		at,
		yen: z.int(),
		details,
	}),
]);
export type AssetInput = z.output<typeof command>;

export function assetRouter(panel?: AssetPanel) {
	return new Hono<WebContext>()
		.get("/api/assets", async (c) => {
			const owner = c.get("owner");
			if (!panel || !owner?.trim()) return c.json({ error: "forbidden" }, 403);
			return c.json(
				{
					...(await panel.load()),
					viewer: Array.from(
						new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(owner))),
						(b) => b.toString(16).padStart(2, "0"),
					).join(""),
					categories: [...categories],
					plans: [...plans],
					liquidity: [...liquidity],
				},
				200,
			);
		})
		.post("/api/assets", bodyLimit({ maxSize: 32768 }), async (c) => {
			const owner = c.get("owner");
			if (
				!panel ||
				!owner?.trim() ||
				c.req.header("Origin") !== new URL(c.req.url).origin ||
				c.req.header("Content-Type") !== "application/json" ||
				c.req.header("X-Family-Request") !== "1"
			)
				return c.json({ error: "forbidden" }, 403);
			const value = command.safeParse(await c.req.json().catch(() => null));
			if (!value.success) return c.json({ error: "invalid" }, 400);
			const result = await panel.change(owner, value.data);
			if (result !== "ok") return c.json({ error: result }, result === "conflict" ? 409 : 400);
			return c.json({ ok: true }, 200);
		});
}
