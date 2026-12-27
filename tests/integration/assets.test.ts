import { env } from "cloudflare:workers";
import { Hono } from "hono";
import { beforeAll, expect, it } from "vitest";
import accounts from "../../migrations/0010_private_balances.sql?raw";
import assets from "../../migrations/0016_assets.sql?raw";
import { assetPanel } from "../../src/bootstrap/assets";
import { createBalanceRepository } from "../../src/infrastructure/persistence/d1/balances";
import { assetRouter } from "../../src/presentation/router/assets";
import type { WebContext } from "../../src/presentation/router/calendar";
const db = (env as unknown as { DB: D1Database }).DB;
beforeAll(async () => {
	for (const sql of [accounts, assets])
		await db.exec(sql.replace(/--[^\n]*/g, "").replace(/\n/g, " "));
});
const label = { category: "投資信託", plan: "NISA", liquid: "売却・出金が必要" } as const;
const profile = { ...label, bank: "A", holder: "テスト", included: true };
const panel = assetPanel(db, "family");
const api = new Hono<WebContext>()
	.use("*", async (c, next) => {
		c.set("owner", "fictional");
		await next();
	})
	.route("/", assetRouter(panel));
function post(body: unknown, origin = "http://localhost") {
	return api.request("/api/assets", {
		method: "POST",
		headers: { "Content-Type": "application/json", "X-Family-Request": "1", Origin: origin },
		body: JSON.stringify(body),
	});
}
it("stores Web allocations once, checks origin, stale edits, owner and immutable FX", async () => {
	const id = crypto.randomUUID();
	const add = { type: "create", id, name: "架空証券", profile };
	expect((await post(add, "https://invalid.test")).status).toBe(403);
	expect((await post({ ...add, owner: "other" })).status).toBe(400);
	expect((await post(add)).status).toBe(200);
	const at = "2020-03-01T00:00:00.000Z";
	const fx = { usd: "1.01", rate: "150", at };
	const details = { parts: [{ ...label, yen: 152 }], fx };
	const entry = {
		type: "record",
		id,
		key: crypto.randomUUID(),
		at,
		head: 0,
		version: 1,
		yen: 152,
		details,
	} as const;
	expect((await post({ ...entry, yen: 151 })).status).toBe(400);
	expect((await post(entry)).status).toBe(200);
	expect((await post(entry)).status).toBe(200);
	expect(
		(await post({ ...entry, details: { parts: [{ ...label, category: "株式", yen: 152 }], fx } }))
			.status,
	).toBe(409);
	expect((await post({ ...entry, key: crypto.randomUUID() })).status).toBe(409);
	expect(await panel.change("other", entry)).toBe("invalid");
	const [account] = (await panel.load("fictional")).accounts;
	expect(account?.history).toHaveLength(1);
	expect(account?.history[0]?.details).toEqual(details);
	expect(await createBalanceRepository(db).latest("fictional")).toMatchObject([
		{ record: { balance_yen: 152 } },
	]);
	expect(
		(
			await post({
				type: "profile",
				id,
				head: account?.head,
				version: 1,
				profile: { ...profile, included: false },
			})
		).status,
	).toBe(200);
});
it("shares registered accounts and their history within one family, retaining owner-only writes", async () => {
	const repo = createBalanceRepository(db);
	const a = await repo.create("familyA", "例");
	await repo.record("familyA", {
		account_id: a.id,
		balance_yen: 300,
		as_of: "2020-01-01T00:00:00.000Z",
		idempotency_key: "legacy-01",
	});
	const other = assetPanel(db, "second");
	const read = () => panel.load("familyB");
	expect((await read()).accounts.some((x) => x.id === a.id)).toBe(false);
	const account = (await panel.load("familyA")).accounts.find((x) => x.id === a.id);
	if (!account) throw Error("missing");
	const register = { type: "profile", version: 0, id: a.id, head: account.head, profile } as const;
	expect(await panel.change("familyA", register)).toBe("ok");
	const shared = await read();
	expect(shared.accounts.find((x) => x.id === a.id)).toMatchObject({
		mine: false,
		history: [{ yen: 300 }],
	});
	expect(shared.summary.total).toBe("300");
	expect(await panel.change("familyB", { ...register, version: 1 })).toBe("conflict");
	expect((await other.load("familyB")).accounts).toEqual([]);
});
