import { env } from "cloudflare:workers";
import { Hono } from "hono";
import { beforeAll, beforeEach, expect, it } from "vitest";
import accounts from "../../migrations/0010_private_balances.sql?raw";
import assets from "../../migrations/0016_assets.sql?raw";
import moneytreeMigration from "../../migrations/0019_moneytree.sql?raw";
import moneytreeIdMigration from "../../migrations/0020_moneytree_account_id.sql?raw";
import balanceVersion from "../../migrations/0021_balance_account_version.sql?raw";
import weeklySettings from "../../migrations/0022_weekly_asset_suggestions.sql?raw";
import fundsMigration from "../../migrations/0023_family_asset_funds.sql?raw";
import spendingMigration from "../../migrations/0024_family_asset_spending.sql?raw";
import householdMigration from "../../migrations/0025_family_asset_household.sql?raw";
import reviewMigration from "../../migrations/0026_family_asset_review.sql?raw";
import { manageBalances } from "../../src/application/balances/manage-balances";
import { assetPanel } from "../../src/bootstrap/assets";
import { spendingView } from "../../src/domain/assets/spending";
import { createBalanceRepository } from "../../src/infrastructure/persistence/d1/balances";
import { assetRouter } from "../../src/presentation/router/assets";
import type { WebContext } from "../../src/presentation/router/calendar";
const db = (env as unknown as { DB: D1Database }).DB;
import assetSettings from "../../migrations/0017_family_asset_settings.sql?raw";
beforeAll(async () => {
	await db.exec(assetSettings.replaceAll("\n", " "));
	await db.exec(weeklySettings);
	await db.exec(reviewMigration.replaceAll("\n", " "));
	await db.exec(householdMigration.replaceAll("\n", " "));
	await db.exec(spendingMigration.replaceAll("\n", " "));
	await db.exec(fundsMigration.replaceAll("\n", " "));
	for (const sql of [accounts, assets, moneytreeMigration, moneytreeIdMigration, balanceVersion])
		await db.exec(sql.replace(/--[^\n]*/g, "").replace(/\n/g, " "));
});
beforeEach(async () => {
	await db.exec("DELETE FROM family_asset_review");
	await db.exec("DELETE FROM family_asset_spending");
	await db.exec("DELETE FROM family_asset_household");
	await db.exec("DELETE FROM family_asset_funds");
	await db.exec("DELETE FROM family_asset_settings");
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
	const [account] = (await panel.load()).accounts;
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
	const read = () => panel.load();
	expect((await read()).accounts.some((x) => x.id === a.id)).toBe(false);
	const register = { type: "profile", version: 0, id: a.id, head: 1, profile } as const;
	expect((await read()).accounts).toEqual([]);
	expect(await createBalanceRepository(db, "family").accounts()).toEqual([]);
	for (const actor of ["familyA", "familyB"])
		expect(await panel.change(actor, register)).toBe("conflict");
	expect(
		await db
			.prepare("SELECT family_group FROM private_balance_accounts WHERE id=?")
			.bind(a.id)
			.first(),
	).toEqual({ family_group: null });
	expect(
		await db
			.prepare("SELECT balance_yen FROM private_balance_records WHERE account_id=?")
			.bind(a.id)
			.first("balance_yen"),
	).toBe(300);
	const account = await createBalanceRepository(db, "family").create("familyA", "家族口座");
	const savedFirst = await createBalanceRepository(db, "family").record("familyA", {
		account_id: account.id,
		balance_yen: 300,
		as_of: "2020-01-01T00:00:00.000Z",
		idempotency_key: "family-01",
	});
	const update = { ...register, id: account.id, head: savedFirst.sequence };
	expect(await panel.change("familyA", update)).toBe("ok");
	const shared = await read();
	expect(shared.accounts.find((x) => x.id === account.id)).toMatchObject({
		profile,
		history: [{ yen: 300 }],
	});
	expect(shared.summary.total).toBe("300");
	expect(await other.change("familyA", { ...update, version: 1 })).toBe("conflict");
	expect(await panel.change("familyB", { ...update, version: 1 })).toBe("ok");
	expect(await panel.change("familyA", { ...update, version: 1 })).toBe("conflict");
	const family = createBalanceRepository(db, "family");
	const foreign = createBalanceRepository(db, "second");
	const input = {
		account_id: account.id,
		balance_yen: 450,
		as_of: "2021-01-01T00:00:00.000Z",
		idempotency_key: "family-test",
	};
	await expect(foreign.record("familyA", input)).rejects.toThrow("account_not_found");
	await expect(foreign.history(account.id, input.as_of, input.as_of, 10)).rejects.toThrow(
		"account_not_found",
	);
	const saved = await family.record("familyB", input);
	expect((await panel.load()).summary.total).toBe("450");
	expect(await family.history(account.id, input.as_of, input.as_of, 10)).toEqual([saved]);
	expect(await foreign.accounts()).toEqual([]);
	const entry = {
		type: "record",
		id: account.id,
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
	expect((await other.load()).accounts).toEqual([]);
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
	const accountView = (await panel.load()).accounts[0];
	if (!accountView) throw Error("missing");
	expect(
		await panel.change("example", {
			type: "profile",
			id: account.id,
			version: accountView.version,
			head: record.sequence,
			profile,
		}),
	).toBe("ok");
	expect((await panel.load()).summary.invalid).toEqual([account.id]);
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

it("shares one goal and report preference per family with versioned edits and explicit clearing", async () => {
	const goal = { yen: 3200000, month: "2031-10" };
	const save = { type: "settings", version: 0, weekly: false, report: true, goal };
	expect((await panel.load()).settings).toEqual({
		version: 0,
		weekly: false,
		report: false,
		goal: null,
	});
	expect((await post({ ...save, goal: { ...goal, month: "2031-13" } })).status).toBe(400);
	expect((await post({ ...save, goal: { ...goal, yen: 0 } })).status).toBe(400);
	expect((await post(save, "https://invalid.test")).status).toBe(403);
	expect((await post(save)).status).toBe(200);
	expect((await post(save)).status).toBe(409);
	expect((await panel.load()).settings).toEqual({ version: 1, weekly: false, report: true, goal });
	expect((await assetPanel(db, "elsewhere").load()).settings).toEqual({
		version: 0,
		weekly: false,
		report: false,
		goal: null,
	});
	expect(
		await panel.change("another", {
			type: "settings",
			version: 1,
			goal: null,
			weekly: false,
			report: true,
		}),
	).toBe("ok");
	expect((await post({ ...save, version: 1 })).status).toBe(409);
	expect((await panel.load()).settings).toEqual({
		version: 2,
		goal: null,
		weekly: false,
		report: true,
	});
});

import { familyAssets } from "../../src/application/balances/assets";
import { assetStore } from "../../src/infrastructure/persistence/d1/assets";
it("indexes Sunday observations beyond the Web history limit and retains sync version", async () => {
	const clock = () => Date.parse("2027-01-04T00:00:00Z");
	const repo = createBalanceRepository(db, "family", clock);
	const moneytree = { institution_entity_key: "sample", moneytree_account_id: 123456 };
	const a = await repo.create("example", "架空投信", profile, moneytree);
	const entry = {
		account_id: a.id,
		moneytree,
		balance_yen: 100,
		source_updated_at: "2026-12-24T00:00:00.000Z",
	};
	const prior = "2026-12-26T23:00:00.000Z";
	const latest = "2027-01-02T23:00:00.000Z";
	expect(await repo.sync(prior, [entry])).toMatchObject([{ status: "saved" }]);
	expect(await repo.sync(prior, [entry])).toMatchObject([{ status: "already_saved" }]);
	expect(await repo.sync(latest, [entry])).toMatchObject([{ status: "stale" }]);
	const panel = familyAssets(assetStore(db, "family"), clock);
	expect((await panel.load()).summary.weekly).toMatchObject({
		current: { missing: 1 },
		delta: null,
	});
	expect(
		await repo.sync(latest, [
			{ ...entry, source_updated_at: "2027-01-01T02:00:00.000Z", balance_yen: 120 },
		]),
	).toMatchObject([{ status: "saved" }]);
	await db
		.prepare(`INSERT INTO private_balance_records(owner_id,account_id,balance_yen,as_of,recorded_at,idempotency_key)
 WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<101)
 SELECT 'example',?,8,?,?,'fixture'||i FROM n`)
		.bind(a.id, latest, latest)
		.run();
	const data = await panel.load();
	expect(data.accounts[0]?.history).toHaveLength(100);
	expect(data.summary.weekly).toMatchObject({
		current: { observed: latest, unverified: 0, ready: "0" },
		delta: "20",
	});
	expect(JSON.stringify(data)).not.toContain("moneytree_account_id");
	await repo.link(a.id, a.version, { ...moneytree, moneytree_account_id: 2 });
	expect(
		await repo.sync(latest, [
			{
				...entry,
				moneytree: { ...moneytree, moneytree_account_id: 2 },
				source_updated_at: "2027-01-01T02:00:00.000Z",
				balance_yen: 120,
			},
		]),
	).toMatchObject([{ status: "stale" }]);
	expect((await panel.load()).summary.weekly).toMatchObject({
		current: { missing: 1 },
		delta: null,
	});
});

it("persists the weekly opt-in per family and resets it with the master switch", async () => {
	const settings = { type: "settings", version: 0, goal: null, report: true, weekly: true };
	expect((await post(settings)).status).toBe(200);
	expect((await panel.load()).settings.weekly).toBe(true);
	expect((await assetPanel(db, "elsewhere").load()).settings.weekly).toBe(false);
	expect((await post({ ...settings, version: 1, report: false })).status).toBe(200);
	expect((await panel.load()).settings.weekly).toBe(false);
});

it("shares earmarks across the family but never overbooks deposits or changes net worth", async () => {
	const id = crypto.randomUUID();
	const cash = { category: "預貯金", liquid: "すぐ使える", plan: "通常" };
	expect(
		(await post({ type: "create", id, name: "架空預金", profile: { ...profile, ...cash } })).status,
	).toBe(200);
	const at = new Date().toISOString();
	const save = (head: number, yen: number) =>
		post({
			type: "record",
			id,
			head,
			version: 1,
			key: crypto.randomUUID(),
			yen,
			at,
			details: { parts: [{ ...cash, yen }], fx: null },
		});
	expect((await save(0, 5000000)).status).toBe(200);
	const data = await panel.web();
	const head = data.accounts[0]?.head;
	const goal = {
		name: "進学",
		month: "2099-04",
		id: crypto.randomUUID(),
		yen: 6000000,
		shares: [{ id, yen: 3000000 }],
	};
	const cmd = {
		type: "fund",
		version: 0,
		asOf: data.funds.month,
		close: false,
		goal,
		targets: [{ id, head, version: 1 }],
	};
	expect((await post(cmd, "https://example.org")).status).toBe(403);
	const other = { ...goal, id: crypto.randomUUID(), name: "修繕" };
	const race = await Promise.all([post(cmd), post({ ...cmd, goal: other })]);
	expect(race.map((r) => r.status).sort()).toEqual([200, 409]);
	const current = await panel.web();
	const first = current.funds.goals[0];
	const second = first?.id === goal.id ? other : goal;
	expect((await post({ ...cmd, version: 1, goal: second })).status).toBe(400);
	expect(
		(await post({ ...cmd, version: 1, goal: { ...second, shares: [{ id, yen: 1000000 }] } }))
			.status,
	).toBe(200);
	expect((await panel.web()).funds.deposits[0]?.free).toBe(1000000);
	expect((await panel.load()).summary.total).toBe("5000000");
	expect((await assetPanel(db, "other").web()).funds.goals).toEqual([]);
	const selected = first?.id === goal.id ? goal : other;
	const batch = {
		...cmd,
		version: 2,
		goal: { ...selected, shares: [{ id, yen: 4000000 }] },
		others: [{ id: second.id, shares: [{ id, yen: 1000000 }] }],
	};
	expect((await post({ ...batch, goal: second })).status).toBe(400);
	expect((await post(batch)).status).toBe(200);
	expect((await panel.web()).funds.deposits[0]?.free).toBe(0);
	expect((await save(head ?? 0, 2000000)).status).toBe(200);
	const reduced = await panel.web();
	expect(reduced.funds.monthly).toBeNull();
	const close = {
		...cmd,
		version: 3,
		close: true,
		goal: { ...(first?.id === goal.id ? goal : other), shares: [] },
	};
	expect((await post(close)).status).toBe(409);
	expect(
		(await post({ ...close, targets: [{ id, head: reduced.accounts[0]?.head, version: 1 }] }))
			.status,
	).toBe(200);
	expect((await panel.web()).funds.deposits[0]?.free).toBe(1000000);
});
it("keeps monthly spending web-only and rejects replay, wrong dates and cross-origin saves", async () => {
	const month = "2024-01";
	const entry = { day: "2024-01-02", shop: "架空", yen: 1200, key: "a".repeat(64) };
	const data = { month, complete: true, entries: [entry], source: "架空カード", version: 0 };
	const save = (value: unknown, origin = "http://localhost") =>
		api.request("/api/spending", {
			method: "POST",
			headers: { Origin: origin, "X-Family-Request": "1", "Content-Type": "application/json" },
			body: JSON.stringify(value),
		});
	expect((await save(data, "https://other.example")).status).toBe(403);
	expect((await save({ ...data, month: "2024-02" })).status).toBe(400);
	expect((await save({ ...data, entries: [entry, entry] })).status).toBe(400);
	expect((await save(data)).status).toBe(200);
	expect((await save(data)).status).toBe(409);
	const result = await api.request("/api/spending", { headers: { "X-Family-Month": month } });
	expect(await result.json()).toMatchObject({
		total: 1200,
		current: { version: 1, entries: [entry] },
	});
	expect((await assetPanel(db, "other").spending(month)).current.entries).toEqual([]);
	expect(JSON.stringify(await panel.web())).not.toContain("架空カード");
});
it("keeps monthly household totals separate from imports, mixed identities and stale changes", async () => {
	const cmd = {
		type: "household",
		month: "2024-01",
		version: 0,
		income: 400000,
		consumption: 340000,
	};
	expect((await post({ ...cmd, month: "2999-01" })).status).toBe(400);
	expect((await post({ ...cmd, income: -1 })).status).toBe(400);
	expect((await post(cmd)).status).toBe(200);
	expect((await post(cmd)).status).toBe(409);
	const data = await panel.web();
	expect(data.household.find((r) => r.month === cmd.month)?.result?.savings).toBe(60000);
	expect(await panel.load()).not.toHaveProperty("household");
	expect((await assetPanel(db, "other").web()).household.some((r) => r.income !== null)).toBe(
		false,
	);
	expect((await post({ ...cmd, version: 1, income: null })).status).toBe(200);
	expect((await panel.web()).household.find((r) => r.month === cmd.month)?.result).toBeNull();
});

// First by priority at each visit, not by order of entry.
it("limits the web review to the family's first topic each JST month and hides resolved advice", async () => {
	const store = assetStore(db, "family");
	const web = familyAssets(store, () => Date.parse("2026-02-28T15:00:00Z"));
	for (const month of ["2025-11", "2025-12", "2026-01", "2026-02"]) {
		const entries = Array.from({ length: month === "2026-02" ? 2 : 1 }, (_, i) => ({
			day: `${month}-10`,
			key: String(i),
			shop: "架空商店",
			yen: 500,
		}));
		expect(
			await web.saveSpending({ month, version: 0, source: "架空カード", entries, complete: true }),
		).toBe("ok");
	}
	const goal = {
		id: "fund",
		name: "入学資金",
		start: "2026-01",
		month: "2027-01",
		initial: 0,
		yen: 120000,
		closed: false,
		confirmed: "2026-02",
		shares: [],
	};
	expect(await store.saveFunds({ version: 0, goals: [goal] }, [])).toBe(true);
	const summary = await store.spendingSummary("2025-11", "2026-02");
	expect(summary.find((s) => s.month === "2026-02")?.totals).toEqual([
		{ shop: "架空商店", count: 2, yen: 1000, refund: 0 },
	]);
	expect(JSON.stringify(summary)).not.toMatch(/"day"|"key"|"entries"/);
	expect(await assetStore(db, "other").spendingSummary("2025-11", "2026-02")).toEqual([]);
	const first = (await web.web()).review;
	expect(first?.title).toContain("架空商店");
	expect(first).not.toHaveProperty("key");
	expect((await web.web()).review).toEqual(first);
	expect(
		await store.saveFunds({ version: 1, goals: [{ ...goal, confirmed: "2026-03" }] }, []),
	).toBe(true);
	const noCard = familyAssets(
		{
			...store,
			spendingSummary: async () => {
				throw Error("unexpected summary");
			},
			spending: async () => {
				throw Error("unexpected details");
			},
		},
		() => Date.parse("2026-02-28T15:00:00Z"),
	);
	expect((await noCard.web()).review?.title).toBe("入学資金");
	expect(await store.saveFunds({ version: 2, goals: [{ ...goal, closed: true }] }, [])).toBe(true);
	expect((await web.web()).review).toEqual(first);
	expect(await db.prepare("SELECT count(*) AS n FROM family_asset_review").first("n")).toBe(0);
	expect(await web.load()).not.toHaveProperty("review");
	expect(JSON.stringify(await web.load())).not.toContain("架空商店");
	expect(
		(await familyAssets(assetStore(db, "other"), () => Date.parse("2026-03-01")).web()).review,
	).toBeNull();
	expect(
		await web.saveSpending({
			month: "2026-02",
			version: 1,
			source: "架空カード",
			entries: [],
			complete: false,
		}),
	).toBe("ok");
	expect((await web.web()).review).toBeNull();
	expect(await store.spendingSummary("2025-11", "2026-02")).toEqual([]);
});

it("matches card details and summary across refunds, ties and an empty month", async () => {
	const store = assetStore(db, "family");
	const periods = ["2025-11", "2025-12", "2026-01", "2026-02"];
	for (const month of periods) {
		const amounts =
			month === "2025-12"
				? []
				: month === "2026-02"
					? [400, 400, 400, 400, 3200, -50, 1000]
					: [300, 300, 350];
		const entries = amounts.map((yen, i) => ({
			day: `${month}-12`,
			key: String(i),
			shop: i > 3 || (i === 2 && amounts.length === 3) ? "返金" : i % 2 === 0 ? "Z" : "A",
			yen,
		}));
		expect(
			await store.saveSpending({ month, version: 0, complete: true, source: "テスト", entries }),
		).toBe(true);
	}
	const snapshot = await store.spendingSummary("2025-11", "2026-02");
	const summary = spendingView(snapshot, "2026-02", "2026-03");
	const details = spendingView(await store.spending("2025-11", "2026-02"), "2026-02", "2026-03");
	expect(summary.shops).toEqual(details.shops);
	expect(summary.suggestion).toEqual(details.suggestion);
	expect(summary.suggestion?.shop).toBe("Z");
	expect(summary.shops.find((s) => s.shop === "返金")?.candidate).toBe(false);
	expect(
		await store.saveSpending({
			month: "2025-12",
			source: "別",
			version: 1,
			complete: true,
			entries: [],
		}),
	).toBe(true);
	expect(await store.spendingSummary("2025-11", "2026-02")).toEqual([]);
});
