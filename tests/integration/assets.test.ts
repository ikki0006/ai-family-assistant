import { env } from "cloudflare:workers";
import { Hono } from "hono";
import { beforeAll, beforeEach, expect, it } from "vitest";
import accounts from "../../migrations/0010_private_balances.sql?raw";
import assets from "../../migrations/0016_assets.sql?raw";
import { manageBalances } from "../../src/application/balances/manage-balances";
import { assetPanel } from "../../src/bootstrap/assets";
import { createBalanceRepository } from "../../src/infrastructure/persistence/d1/balances";
import { assetRouter } from "../../src/presentation/router/assets";
import type { WebContext } from "../../src/presentation/router/calendar";
const db = (env as unknown as { DB: D1Database }).DB;
beforeAll(async () => {
	for (const sql of [accounts, assets])
		await db.exec(sql.replace(/--[^\n]*/g, "").replace(/\n/g, " "));
});
beforeEach(async () => {
	await db.exec("DELETE FROM private_balance_records");
	await db.exec("DELETE FROM private_balance_accounts");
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
	expect(await assetPanel(db, "other").change("fictional", entry)).toBe("invalid");
	expect(await panel.change("other", entry)).toBe("ok");
	const [account] = (await panel.load("fictional")).accounts;
	expect(account?.history).toHaveLength(1);
	expect(account?.history[0]?.details).toEqual(details);
	expect(await createBalanceRepository(db, "family").latest()).toMatchObject([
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
it("shares registered accounts and their history within one family, allowing edits by other family members", async () => {
	const a = { id: crypto.randomUUID() };
	await db
		.prepare("INSERT INTO private_balance_accounts(id,owner_id,display_name) VALUES(?,?,?)")
		.bind(a.id, "familyA", "例")
		.run();
	await db
		.prepare(
			"INSERT INTO private_balance_records(owner_id,account_id,balance_yen,as_of,recorded_at,idempotency_key) VALUES(?,?,?,?,?,?)",
		)
		.bind("familyA", a.id, 300, "2020-01-01T00:00:00.000Z", "2020-01-01T00:00:00.000Z", "legacy-01")
		.run();
	const other = assetPanel(db, "second");
	const read = () => panel.load("familyB");
	expect((await read()).accounts.some((x) => x.id === a.id)).toBe(false);
	const account = (await panel.load("familyA")).accounts.find((x) => x.id === a.id);
	if (!account) throw Error("missing");
	const register = { type: "profile", version: 0, id: a.id, head: account.head, profile } as const;
	expect((await read()).accounts).toEqual([]);
	expect(await createBalanceRepository(db, "family").accounts()).toEqual([]);
	expect(await panel.change("familyB", register)).toBe("conflict");
	expect(await panel.change("familyA", register)).toBe("ok");
	const shared = await read();
	expect(shared.accounts.find((x) => x.id === a.id)).toMatchObject({
		profile,
		history: [{ yen: 300 }],
	});
	expect(shared.summary.total).toBe("300");
	expect(await other.change("familyA", { ...register, version: 1 })).toBe("conflict");
	expect(await panel.change("familyB", { ...register, version: 1 })).toBe("ok");
	expect(await panel.change("familyA", { ...register, version: 1 })).toBe("conflict");
	const family = createBalanceRepository(db, "family");
	const foreign = createBalanceRepository(db, "second");
	const input = {
		account_id: a.id,
		balance_yen: 450,
		as_of: "2021-01-01T00:00:00.000Z",
		idempotency_key: "family-test",
	};
	await expect(foreign.record("familyA", input)).rejects.toThrow("account_not_found");
	await expect(foreign.history(a.id, input.as_of, input.as_of, 10)).rejects.toThrow(
		"account_not_found",
	);
	const saved = await family.record("familyB", input);
	expect((await panel.load("familyA")).summary.total).toBe("450");
	expect(await family.history(a.id, input.as_of, input.as_of, 10)).toEqual([saved]);
	expect(await foreign.accounts()).toEqual([]);
	const entry = {
		type: "record",
		id: a.id,
		version: 2,
		head: saved.sequence,
		key: crypto.randomUUID(),
		at: "2022-01-01T00:00:00.000Z",
		yen: 510,
		details: { parts: [{ ...label, yen: 510 }], fx: null },
	} as const;
	expect(
		await panel.change("familyB", {
			...entry,
			details: { ...entry.details, parts: [...entry.details.parts] },
		}),
	).toBe("ok");
	expect(await family.latest()).toMatchObject([{ record: { balance_yen: 510 } }]);
	expect((await other.load("familyB")).accounts).toEqual([]);
});

it("distinguishes zero from missing balances and flags a misclassified liability in Web and MCP", async () => {
	const mcp = manageBalances(createBalanceRepository(db, "family"), "example");
	const account = await mcp.createAccount("架空の負債");
	expect(await mcp.summary()).toMatchObject({ total_yen: null, complete: false });
	const record = await mcp.recordBalance({
		account_id: account.id,
		balance_yen: -300,
		as_of: "2020-01-01T00:00:00Z",
		idempotency_key: "liability-key",
	});
	expect(await mcp.summary()).toMatchObject({ total_yen: "-300", complete: true });
	const a = (await panel.load("example")).accounts[0];
	if (!a) throw Error("missing");
	expect(
		await panel.change("example", {
			type: "profile",
			id: account.id,
			version: a.version,
			head: record.sequence,
			profile,
		}),
	).toBe("ok");
	expect((await panel.load("example")).summary.invalid).toEqual([account.id]);
	expect(await mcp.summary()).toMatchObject({
		total_yen: null,
		complete: false,
		accounts: [{ invalid: true, record: null }],
	});
	await mcp.recordBalance({
		account_id: account.id,
		balance_yen: 0,
		as_of: "2020-01-02T00:00:00Z",
		idempotency_key: "zero-key",
	});
	expect(await mcp.summary()).toMatchObject({
		total_yen: "0",
		complete: true,
		accounts: [{ invalid: false }],
	});
});
