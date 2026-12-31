import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import type { AssetPanel } from "../../application/ports/assets";
import { categories, liquidity, plans } from "../../domain/assets/value";
import { label, name, profile } from "./asset-profile";
import type { WebContext } from "./calendar";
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
const shares = z.array(z.strictObject({ id: z.uuid(), yen: z.int().positive() })).max(150);
const command = z.discriminatedUnion("type", [
	z.strictObject({
		type: z.literal("household"),
		version: z.int().nonnegative(),
		month: z.string().regex(/^[1-9]\d{3}-(0[1-9]|1[0-2])$/),
		income: z.int().nonnegative().nullable(),
		consumption: z.int().nonnegative().nullable(),
		principal: z.int().nonnegative().nullable().optional(),
		fromBank: z.boolean().optional(),
	}),
	z.strictObject({
		type: z.literal("fund"),
		version: z.int().nonnegative(),
		asOf: z.string().regex(/^[1-9]\d{3}-(0[1-9]|1[0-2])$/),
		close: z.boolean(),
		others: z
			.array(z.strictObject({ id: z.uuid(), shares }))
			.max(50)
			.optional(),
		targets: z.array(z.strictObject(target)).max(150),
		goal: z.strictObject({
			id: z.uuid(),
			name: name.min(1),
			yen: z.int().positive(),
			month: z.string().regex(/^[1-9]\d{3}-(0[1-9]|1[0-2])$/),
			shares,
		}),
	}),
	z.strictObject({
		type: z.literal("settings"),
		version: z.int().nonnegative(),
		report: z.boolean(),
		weekly: z.boolean(),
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

const period = z.string().regex(/^[1-9]\d{3}-(0[1-9]|1[0-2])$/);
const card = z.string().regex(/^[0-9a-f]{32}$/);
const selection = z.object({
	month: period,
	selected: z.union([z.literal("all"), card]).optional(),
});
const spending = z.strictObject({
	cardId: z.union([card, z.literal("new")]).optional(),
	month: period,
	version: z.int().nonnegative(),
	source: name.min(1),
	complete: z.boolean(),
	entries: z
		.array(
			z.strictObject({
				key: z.string().regex(/^[a-f0-9]{64}$/),
				day: z.iso.date(),
				shop: name.min(1),
				necessary: z.boolean().optional(),
				yen: z
					.int()
					.min(-1000000000)
					.max(1000000000)
					.refine((n) => n !== 0),
			}),
		)
		.max(1000),
});
function validPost(c: Context<WebContext>) {
	return (
		c.get("owner")?.trim() &&
		c.req.header("Origin") === new URL(c.req.url).origin &&
		c.req.header("Content-Type") === "application/json" &&
		c.req.header("X-Family-Request") === "1"
	);
}
export function assetRouter(panel?: AssetPanel) {
	return new Hono<WebContext>()
		.get("/api/spending", async (c) => {
			if (!panel || !c.get("owner")?.trim()) return c.json({ error: "forbidden" }, 403);
			const query = selection.safeParse({
				month: c.req.header("X-Family-Month"),
				selected: c.req.header("X-Family-Card"),
			});
			if (!query.success) return c.json({ error: "invalid" }, 400);
			const { month, selected } = query.data;
			const cardId = selected === "all" ? undefined : selected;
			const result = await panel.spending(month, cardId);
			if (!selected && result.cards.length > 1) return c.json({ error: "conflict" }, 409);
			if (cardId && !result.current.cardId) return c.json({ error: "not_found" }, 404);
			// Legacy editors spread the whole current object into a month-only POST.
			if (!selected) result.current.cardId = undefined;
			return c.json(result, 200);
		})
		.post("/api/spending", bodyLimit({ maxSize: 524288 }), async (c) => {
			if (!panel || !validPost(c)) return c.json({ error: "forbidden" }, 403);
			const parsed = spending.safeParse(await c.req.json().catch(() => null));
			if (!parsed.success) return c.json({ error: "invalid" }, 400);
			const outcome = await panel.saveSpending(parsed.data);
			if (outcome !== "ok") return c.json({ error: outcome }, outcome === "conflict" ? 409 : 400);
			return c.json({ ok: true }, 200);
		})
		.get("/api/assets", async (c) => {
			const owner = c.get("owner");
			if (!panel || !owner?.trim()) return c.json({ error: "forbidden" }, 403);
			return c.json(
				{
					...(await panel.web()),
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
			if (!panel || !validPost(c)) return c.json({ error: "forbidden" }, 403);
			const value = command.safeParse(await c.req.json().catch(() => null));
			if (!value.success) return c.json({ error: "invalid" }, 400);
			const result = await panel.change(owner, value.data);
			if (result !== "ok") return c.json({ error: result }, result === "conflict" ? 409 : 400);
			return c.json({ ok: true }, 200);
		});
}
