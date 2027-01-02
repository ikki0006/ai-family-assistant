import { env } from "cloudflare:workers";
import { Hono } from "hono";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import memoryMigration from "../../migrations/0005_long_term_memories.sql?raw";
import profileMigration from "../../migrations/0007_family_profiles.sql?raw";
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
import principalMigration from "../../migrations/0027_household_principal.sql?raw";
import proposalMigration from "../../migrations/0028_moneytree_household.sql?raw";
import memoryRules from "../../migrations/0031_memory_rules.sql?raw";
import spendingCards from "../../migrations/0032_spending_cards.sql?raw";
import { assetQuery, reportSource } from "../../src/application/balances/asset-report";
import { consult } from "../../src/application/balances/consult";
import { manageBalances } from "../../src/application/balances/manage-balances";
import {
	investigation,
	investigationRequest,
} from "../../src/application/improvements/investigation";
import { assetPanel } from "../../src/bootstrap/assets";
import { spendingView } from "../../src/domain/assets/spending";
import { createBalanceRepository } from "../../src/infrastructure/persistence/d1/balances";
import { saveRule } from "../../src/infrastructure/persistence/d1/memory-rules";
import { assetRouter } from "../../src/presentation/router/assets";
import type { WebContext } from "../../src/presentation/router/calendar";
const db = (env as unknown as { DB: D1Database }).DB;
import assetSettings from "../../migrations/0017_family_asset_settings.sql?raw";
beforeAll(async () => {
	await db.exec(profileMigration.replaceAll("\n", " "));
	await db.exec(memoryMigration.replaceAll("\n", " "));
	await db.exec(memoryRules.replace(/--[^\n]*/g, "").replaceAll("\n", " "));
	await db.exec(assetSettings.replaceAll("\n", " "));
	await db.exec(weeklySettings);
	await db.exec(reviewMigration.replaceAll("\n", " "));
	await db.exec(householdMigration.replaceAll("\n", " "));
	await db.exec(principalMigration);
	await db.exec(proposalMigration);
	await db.exec(spendingMigration.replaceAll("\n", " "));
	await db.exec(spendingCards.replaceAll("\n", " "));
	await db.exec(fundsMigration.replaceAll("\n", " "));
	for (const sql of [accounts, assets, moneytreeMigration, moneytreeIdMigration, balanceVersion])
		await db.exec(sql.replace(/--[^\n]*/g, "").replace(/\n/g, " "));
});
beforeEach(async () => {
	await db.exec("DELETE FROM family_asset_review");
	await db.exec("DELETE FROM family_asset_spending_cards");
	await db.exec("DELETE FROM family_asset_cards");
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
	expect((await post({ ...cmd, principal: -1 })).status).toBe(400);
	expect((await post({ ...cmd, income: -1 })).status).toBe(400);
	expect((await post({ ...cmd, principal: 20000 })).status).toBe(200);
	expect((await post(cmd)).status).toBe(409);
	const data = await panel.web();
	expect(data.household.find((r) => r.month === cmd.month)?.result?.savings).toBe(60000);
	expect(data.household.find((r) => r.month === cmd.month)?.available).toBe("40000");
	expect(await panel.load()).not.toHaveProperty("household");
	expect((await assetPanel(db, "other").web()).household.some((r) => r.income !== null)).toBe(
		false,
	);
	expect((await post({ ...cmd, version: 1, income: null })).status).toBe(200);
	expect((await panel.web()).household.find((r) => r.month === cmd.month)?.principal).toBe(20000);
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
	const current = details.current;
	expect(
		await store.saveSpending({
			...current,
			entries: current.entries.map((r) => ({ ...r, necessary: r.shop === "Z" })),
		}),
	).toBe(true);
	const muted = spendingView(
		await store.spendingSummary("2025-11", "2026-02"),
		"2026-02",
		"2026-03",
	);
	expect(muted.suggestion?.shop).toBe("A");
	expect(muted.total).toBe(details.total);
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

import { runInDurableObject } from "cloudflare:test";
import type { GenerationJob } from "../../src/application/ports/generation-queue";
import type { FamilyConversationAgent } from "../../src/bootstrap/family-conversation-agent";
import { shiftMonth } from "../../src/domain/assets/spending";
import { parseGenerationJob } from "../../src/presentation/queue/generation-job";
import { parseWebhook } from "../../src/presentation/router/line-webhook";
const lineGroup = `C${"2".repeat(32)}`;
const linePanel = assetPanel(db, lineGroup);
const namespace = (
	env as unknown as { CONVERSATIONS: DurableObjectNamespace<FamilyConversationAgent> }
).CONVERSATIONS;
type Message = {
	text: string;
	quickReply?: { items: { action: { label: string; data: string } }[] };
};
async function lineHarness(
	agent: FamilyConversationAgent,
	fn: (tools: ReturnType<typeof client>) => Promise<void>,
) {
	const old = globalThis.fetch;
	const tools = client(agent);
	globalThis.fetch = tools.fetch;
	try {
		await fn(tools);
	} finally {
		globalThis.fetch = old;
	}
}
function client(agent: FamilyConversationAgent) {
	const jobs: GenerationJob[] = [];
	const replies: Message[] = [];
	const model: unknown[] = [];
	const decisions: unknown[] = [];
	let finance = "other";
	let direct = true;
	const files = new Map<string, string>();
	let seq = 100;
	let answer = "";
	Object.defineProperty(agent, "env", {
		value: {
			DB: db,
			LINE_ALLOWED_GROUP_ID: lineGroup,
			LINE_CHANNEL_ACCESS_TOKEN: "test",
			AI_GATEWAY_ID: "test",
			JOBS_QUEUE: {
				send: async (raw: unknown) => {
					jobs.push(parseGenerationJob(raw));
				},
			},
			AI: {
				gateway: () => ({
					run: async (req: {
						endpoint: string;
						query: { questions: { directed_to_bot: { type: string } } };
					}) => {
						if (req.endpoint === "v1beta/decisions") {
							decisions.push(req);
							const no = { noul: 0, confidence: 1 };
							return Response.json({
								answers: {
									relation: { choice: "independent", confidence: 1 },
									directed_to_bot:
										req.query.questions.directed_to_bot.type === "choice"
											? { choice: direct ? "assistant" : "family", confidence: 1 }
											: { noul: Number(direct), confidence: 1 },
									should_participate: no,
									schedule_read: no,
									thread: { choice: "new", confidence: 1 },
									intent: { choice: finance, confidence: 0.98 },
								},
							});
						}
						model.push(req);
						return Response.json({
							candidates: [{ finishReason: "STOP", content: { parts: [{ text: answer }] } }],
						});
					},
				}),
			},
		},
		configurable: true,
	});
	const fetch: typeof globalThis.fetch = async (url, init) => {
		if (String(url).includes("api-data.line.me")) {
			const content = files.get(String(url).split("/").at(-2) ?? "");
			if (content === "image")
				return new Response(new Uint8Array([255, 216, 255, 0]), {
					headers: { "content-type": "image/jpeg" },
				});
			return new Response(content, {
				headers: { "content-type": content?.startsWith("%PDF-") ? "application/pdf" : "text/csv" },
			});
		}
		replies.push(JSON.parse(String(init?.body)).messages[0]);
		return Response.json({ sentMessages: [{ id: `reply-${replies.length}` }] });
	};
	const send = async (event: object, actor = "a", groupId = lineGroup) => {
		const events = [
			{
				webhookEventId: `e${++seq}`,
				timestamp: Date.now(),
				source: { type: "group", groupId, userId: actor },
				replyToken: "test",
				...event,
			},
		];
		const input = parseWebhook(JSON.stringify({ events }))?.[0];
		if (!input) throw Error("no event");
		await agent.receive(input);
	};
	const latest = () => replies.at(-1);
	const button = (label: string) => {
		const data = latest()?.quickReply?.items.find((i) => i.action.label === label)?.action.data;
		if (!data) throw Error(`missing button: ${label}, ${latest()?.text}`);
		return data;
	};
	const press = (data: string, actor = "a") =>
		send({ type: "postback", postback: { data } }, actor);
	return {
		jobs,
		replies,
		latest,
		model,
		decisions,
		fetch,
		button,
		press,
		file: async (id: string, fileName: string, content: string, groupId = lineGroup) => {
			files.set(id, content);
			await send(
				{
					type: "message",
					message:
						fileName === "image"
							? { type: "image", id, contentProvider: { type: "line" } }
							: { type: "file", id, fileName, fileSize: content.length },
				},
				"a",
				groupId,
			);
		},
		text: (text: string, id = String(seq + 1)) =>
			send({ type: "message", message: { type: "text", id, text } }),
		unsend: (id: string) => send({ type: "unsend", unsend: { messageId: id } }),
		process: async (response = "", intent = "other", addressed = true) => {
			direct = addressed;
			finance = intent;
			answer = response;
			const job = jobs.shift();
			if (!job) throw Error("missing job");
			await agent.answer(job);
		},
	};
}
const csv =
	"利用日,利用店名,利用金額\n2024/01/03,架空店,1200\n2024/01/03,別,1200\n2024/02/04,店,-200";
it("isolates LINE CSV previews, excludes duplicates and commits each month only by its sender", async () => {
	await runInDurableObject(
		namespace.get(namespace.idFromName(crypto.randomUUID())),
		async (agent, state) => {
			await lineHarness(agent, async (c) => {
				await c.file("1", "paypay.csv", csv, "other");
				expect(c.jobs).toHaveLength(0);
				await c.file("2", "PayPayカード.csv", csv);
				await c.file("2", "PayPayカード.csv", csv);
				expect(c.jobs).toHaveLength(1);
				expect(JSON.stringify(c.jobs)).not.toContain("架空店");
				await c.process();
				expect(c.latest()?.text).toContain("追加 1件");
				expect(c.latest()?.text).toContain("同日同額の候補 1件");
				await c.press(c.button("詳細を見る"));
				expect(c.latest()?.text).toContain("架空店");
				const save = c.button("登録する");
				await c.press(save, "b");
				expect((await linePanel.spending("2024-01")).current.version).toBe(0);
				await c.press(save);
				expect((await linePanel.spending("2024-01")).current.entries).toHaveLength(1);
				expect(c.latest()?.text).toContain("-200円");
				await c.press(c.button("月末まで確認して登録"));
				expect((await linePanel.spending("2024-02")).current.complete).toBe(true);
				expect(state.storage.sql.exec("SELECT * FROM finance_inbox").toArray()).toHaveLength(0);
				await c.press(save);
				expect((await linePanel.spending("2024-01")).current.version).toBe(1);
				await c.file("3", "sample.csv", csv);
				await c.process();
				expect(c.latest()?.text).toContain("カード名");
				await c.text("カード名はPayPayカード");
				expect(c.latest()?.text).toContain("追加はありません");
				await c.press(c.button("この月を飛ばす"));
				expect(c.latest()?.text).toContain("追加はありません");
				expect(c.model).toHaveLength(0);
				expect(
					JSON.stringify(state.storage.sql.exec("SELECT * FROM family_messages").toArray()),
				).not.toContain("架空店");
			});
		},
	);
});
it("previews a PayPay export by usage month without a card name in the filename", async () => {
	await runInDurableObject(
		namespace.get(namespace.idFromName(crypto.randomUUID())),
		async (agent) => {
			await lineHarness(agent, async (c) => {
				const header =
					"利用日/キャンセル日,利用店名・商品名,利用者,決済方法,支払区分,利用金額,手数料,支払総額,当月支払金額,翌月以降繰越金額,調整額,当月お支払日";
				const sample = [
					`\uFEFF${header}`,
					"2024/1/31,架空の店,本人,カード,1回,1200,0,1200,1200,0,0,2024/3/27",
					...Array.from(
						{ length: 125 },
						(_, i) => `2024/2/5,テスト,本人,カード,1回,${200 + i},0,0,0,0,0,2024/3/27`,
					),
				].join("\r\n");
				await c.file("81", "detail202403.csv", sample);
				await c.process();
				expect(c.latest()?.text).toContain("2024-01　PayPayカード");
				expect(c.latest()?.text).toContain("追加 1件　合計 1,200円");
				expect((await linePanel.spending("2024-01")).current.version).toBe(0);
				await c.press(c.button("登録する"));
				expect(c.latest()?.text).toContain("2024-02　PayPayカード");
				expect(c.latest()?.text).toContain("追加 125件");
				await c.press(c.button("登録する"));
				expect((await linePanel.spending("2024-02")).current.entries).toHaveLength(125);
				expect((await linePanel.spending("2024-03")).current.entries).toHaveLength(0);
				expect(c.model).toHaveLength(0);
			});
		},
	);
});

it("detects statement screenshots and PDF automatically, rejects incomplete OCR and cancelled drafts", async () => {
	await runInDurableObject(
		namespace.get(namespace.idFromName(crypto.randomUUID())),
		async (agent, state) => {
			await lineHarness(agent, async (c) => {
				const scan = JSON.stringify({
					statement: true,
					card: "PayPayカード",
					complete: true,
					rows: [{ day: "2024-01-03", shop: "テスト店", yen: 450 }],
				});
				await c.file("11", "image", "image");
				await c.process(scan);
				expect(c.latest()?.text).toContain("テスト店");
				expect(c.model).toHaveLength(1);
				expect(state.storage.sql.exec("SELECT * FROM photo_references").toArray()).toHaveLength(0);
				const save = c.button("登録する");
				await c.unsend("11");
				await c.press(save);
				expect((await linePanel.spending("2024-01")).current.version).toBe(0);
				await c.file("12", "test.pdf", "%PDF-1.7");
				await c.process(scan);
				expect(JSON.stringify(c.model.at(-1))).toContain("application/pdf");
				await c.press(c.button("キャンセル"));
				expect((await linePanel.spending("2024-01")).current.version).toBe(0);
				await c.file("13", "image", "image");
				await c.process('{"statement":true,"complete":false,"rows":[]}');
				expect(c.latest()?.text).not.toContain('"statement"');
				expect(c.latest()?.quickReply).toBeUndefined();
				await c.file("14", "image", "image");
				await c.process(scan);
				await c.press(c.button("登録する"));
				expect((await linePanel.spending("2024-01")).current.entries[0]?.yen).toBe(450);
				// The expired button produces a generic reply, never a statement transcript.
				expect(
					JSON.stringify(state.storage.sql.exec("SELECT * FROM family_messages").toArray()),
				).not.toMatch(/テスト店|PayPay|450円|statement/);
			});
		},
	);
});
it("confirms natural household, balance and allocation updates with versions and calculated feedback", async () => {
	const now = new Date(Date.now() + 32400000).toISOString().slice(0, 7);
	const last = shiftMonth(now, -1);
	const id = crypto.randomUUID();
	const fund = crypto.randomUUID();
	expect(
		await linePanel.change("owner", {
			type: "create",
			id,
			name: "生活口座",
			profile: { ...profile, category: "預貯金", liquid: "すぐ使える", plan: "通常" },
		}),
	).toBe("ok");
	expect(
		await linePanel.change("owner", {
			type: "fund",
			version: 0,
			asOf: now,
			goal: { id: fund, name: "教育費", month: shiftMonth(now, 12), yen: 500000, shares: [] },
			close: false,
			targets: [],
		}),
	).toBe("ok");
	await runInDurableObject(
		namespace.get(namespace.idFromName(crypto.randomUUID())),
		async (agent, state) => {
			await lineHarness(agent, async (c) => {
				await c.text("くろちゃん、先月の手取りは40万円、支出は32万円");
				expect(c.latest()?.text).toContain("400,000円");
				await c.press(c.button("登録する"));
				expect(c.latest()?.text).toContain("80,000円");
				await c.text("先月の支出は35万円");
				const stale = c.button("登録する");
				await linePanel.change("owner", {
					type: "household",
					month: last,
					version: 1,
					income: 440000,
					consumption: 340000,
				});
				await c.press(stale);
				expect(c.latest()?.text).toContain("別の更新");
				await c.text("先月の手取りは40万円、支出は32万円、元本返済は6万円");
				expect(c.latest()?.text).toContain("60,000円");
				await c.press(c.button("登録する"));
				expect(c.latest()?.text).toContain("20,000円");
				expect((await linePanel.web()).household[0]?.available).toBe("20000");
				await c.text("生活口座の残高を15万円に更新");
				await c.press(c.button("登録する"));
				expect((await linePanel.load()).accounts[0]?.history[0]?.yen).toBe(150000);
				await c.text("生活口座から教育費に2万円積み立てて");
				await c.press(c.button("登録する"));
				expect((await linePanel.web()).funds.goals[0]?.status?.held).toBe(20000);
				expect(c.model).toHaveLength(0);
				expect(state.storage.sql.exec("SELECT * FROM family_messages").toArray()).toHaveLength(0);
			});
		},
	);
});

import { decode } from "../../shared/card-file";
it("decodes Shift JIS statement headers in the Worker", async () => {
	const data = new Uint8Array([
		151, 152, 151, 112, 147, 250, 44, 151, 152, 151, 112, 147, 88, 150, 188, 44, 151, 152, 151, 112,
		139, 224, 138, 122,
	]);
	expect(await decode({ size: data.length, arrayBuffer: async () => data.buffer })).toBe(
		"利用日,利用店名,利用金額",
	);
});

it("reviews just the available card data directly in family LINE even without a particle or a budget", async () => {
	const month = shiftMonth(new Date(Date.now() + 32400000).toISOString().slice(0, 7), -1);
	const previous = shiftMonth(month, -1);
	const statement = (month: string, items: [string, number][]) => ({
		month,
		source: "架空カード",
		version: 0,
		complete: true,
		entries: items.map(([shop, yen], i) => ({ shop, day: `${month}-03`, yen, key: String(i) })),
	});
	const card = statement(month, [
		["架空店", 2700],
		["書店", 800],
		["書店", 300],
		["架空店", -100],
		["雑貨", 600],
		["ほか", 550],
	]);
	await linePanel.saveSpending({ ...card, complete: false });
	await linePanel.saveSpending(statement(previous, [["前月店", 850]]));
	await assetStore(db, "other").saveSpending(statement(month, [["別家族", 12345]]));
	await runInDurableObject(
		namespace.get(namespace.idFromName(crypto.randomUUID())),
		async (agent, state) => {
			await lineHarness(agent, async (c) => {
				expect(state.storage.sql.exec("SELECT * FROM family_messages").toArray()).toHaveLength(0);
				await c.text("くろちゃん、先月の家計 振り返って！");
				await c.process("", "household");
				const reply = c.latest()?.text;
				expect(reply).toContain("取込分のみ");
				expect(reply).toContain("利用5回、合計4,850円（返金を反映）");
				expect(reply).toContain("書店　1,100円（2回）");
				expect(reply).toContain("家計全体の収支は未確定");
				expect(reply).not.toMatch(/ほか|別家族|前月差|貯蓄率|前月店/);
				expect(c.latest()?.quickReply).toBeUndefined();
				await linePanel.saveSpending({ ...card, version: 1 });
				await c.text("この前のひと月、うちのお金の出入りどうだった？");
				await c.process("", "household");
				expect(c.latest()?.text).toContain("前月差 +4,000円");
				expect(c.latest()?.text).toContain("確認済み");
				await c.text("家計を振り返って");
				await c.process("", "household");
				expect(c.latest()?.text).toContain("4,850円");
				await c.text("家計を振り返ってみたんだよね");
				await c.process("", "other", false);
				expect(c.replies).toHaveLength(3);
				expect(c.jobs).toHaveLength(0);
				expect(c.model).toHaveLength(0);
				expect(c.decisions).toHaveLength(4);
				expect(c.decisions[0]).toMatchObject({
					query: { questions: { intent: { type: "choice" } } },
				});
				expect(JSON.stringify(c.decisions[0])).not.toMatch(/架空カード|架空店|4,850|書店/);
				expect(JSON.stringify(c.decisions[1])).toContain("4,850円");
				expect(JSON.stringify(c.decisions)).not.toMatch(/別家族|前月店/);
				expect((await linePanel.spending(month)).current.version).toBe(2);
				expect((await linePanel.web()).household[0]?.result).toBeNull();
				const stored = JSON.stringify(
					state.storage.sql.exec("SELECT text FROM family_outgoing").toArray(),
				);
				expect(stored).toContain("4,850円");
				expect(stored).not.toMatch(/別家族|前月店/);
				expect(
					state.storage.sql
						.exec("SELECT text FROM family_outgoing")
						.toArray()
						.map((row) => row.text),
				).toContain(reply);
			});
		},
	);
});
it("uses the existing monthly review after registering a complete statement without changing household income", async () => {
	const last = shiftMonth(new Date(Date.now() + 32400000).toISOString().slice(0, 7), -1);
	for (const by of [-3, -2, -1]) {
		const month = shiftMonth(last, by);
		expect(
			await linePanel.saveSpending({
				month,
				version: 0,
				complete: true,
				source: "PayPayカード",
				entries: [{ shop: "架空書店", yen: 100, day: `${month}-02`, key: "a".repeat(64) }],
			}),
		).toBe("ok");
	}
	await runInDurableObject(
		namespace.get(namespace.idFromName(crypto.randomUUID())),
		async (agent) => {
			await lineHarness(agent, async (c) => {
				await c.file(
					"19",
					"paypay.csv",
					`利用日,利用店名,利用金額\n${last}-02,架空書店,500\n${last}-03,架空書店,400`,
				);
				await c.process();
				await c.press(c.button("月末まで確認して登録"));
				expect(c.latest()?.text).toContain("架空書店の利用");
				expect(c.latest()?.text).toContain("900円");
				expect((await linePanel.web()).household[0]?.consumption).toBeNull();
				expect(c.model).toHaveLength(0);
			});
		},
	);
});

it("keeps pending scans and confirms existing rows after a replay without double counting", async () => {
	await runInDurableObject(
		namespace.get(namespace.idFromName(crypto.randomUUID())),
		async (agent) => {
			await lineHarness(agent, async (c) => {
				const sample = "利用日,利用店名,利用金額\n2024-03-11,例,1200";
				await c.file("61", "paypay.csv", sample);
				await c.process();
				await c.file("62", "paypay.csv", sample.replace("1200", "9999"));
				await c.process();
				expect(c.latest()?.text).toContain("確認待ち");
				await c.press(c.button("登録する"));
				await c.file("63", "other.csv", sample);
				await c.process();
				await c.text("カード名はPayPay");
				expect(c.latest()?.text).toContain("1,200");
				const finish = c.button("この月を確認済みにする");
				await c.press(finish, "b");
				expect((await linePanel.spending("2024-03")).current.complete).toBe(false);
				await c.press(finish);
				expect((await linePanel.spending("2024-03")).current).toMatchObject({
					complete: true,
					entries: [{ yen: 1200 }],
				});
			});
		},
	);
});
it("discards expired previews and does not run OCR after a PDF was withdrawn", async () => {
	await runInDurableObject(
		namespace.get(namespace.idFromName(crypto.randomUUID())),
		async (agent, state) => {
			await lineHarness(agent, async (c) => {
				await c.file("52", "statement.pdf", "%PDF-1.7");
				await c.unsend("52");
				await c.process();
				expect(c.model).toHaveLength(0);
				await c.file("53", "paypay.csv", csv);
				await c.process();
				const confirm = c.button("登録する");
				state.storage.sql.exec("UPDATE finance_inbox SET expires=0");
				await c.press(confirm);
				expect((await linePanel.spending("2024-01")).current.entries).toHaveLength(0);
				await c.file("54", "other.pdf", "%PDF-1.7");
				const count = c.replies.length;
				await c.process('{"statement":false}');
				expect(c.replies).toHaveLength(count);
			});
		},
	);
});

it("selects private plan answers after routing and never writes a hypothetical amount", async () => {
	const store = assetStore(db, "family");
	const p = familyAssets(store, () => Date.parse("2026-01-05"));
	await store.saveHousehold({
		month: "2025-12",
		version: 0,
		income: 400000,
		consumption: 320000,
		principal: 60000,
	});
	await store.saveFunds(
		{
			version: 0,
			goals: [
				{
					id: "e",
					name: "教育費",
					start: "2026-01",
					month: "2027-01",
					yen: 480000,
					initial: 0,
					closed: false,
					confirmed: "2026-01",
					shares: [],
				},
			],
		},
		[],
	);
	for (const latest of ["3月は？", "2月から4月まで", "先月と先月", "1月と2月と3月"]) {
		const select = vi.fn();
		const query = assetQuery(p, select, latest, undefined, {
			at: Date.parse("2031-05-15T12:00:00+09:00"),
		});
		expect(JSON.stringify(query.parametersJsonSchema)).not.toContain("compare_periods");
		await expect(query.read({ view: "compare_periods" })).rejects.toThrow("Invalid asset view");
		expect(select).not.toHaveBeenCalled();
	}
	const observations: string[] = [];
	const observed = assetQuery(
		p,
		() => {},
		"確認",
		(result) => observations.push(result),
	);
	await observed.read({ view: "household" });
	expect(observations).toEqual([]);
	const before = await p.web();
	const unexpected = async () => {
		throw Error("unexpected asset read");
	};
	const focused = familyAssets(
		{ ...store, settings: unexpected, spending: unexpected, spendingSummary: unexpected },
		() => Date.parse("2026-01-05"),
	);
	expect(await focused.planning()).toMatchObject({
		funds: before.funds,
		household: before.household,
	});
	async function ask(view: string, text: string) {
		let resolve = async () => "";
		const tool = assetQuery(
			p,
			(f) => {
				resolve = f;
			},
			text,
			(result) => observations.push(result),
		);
		expect(await tool.read({ view })).toBe("家族の資産を確認します。");
		return resolve();
	}
	expect(await ask("plan", "教育費は間に合う？")).toContain("240,000円不足");
	expect(await ask("household", "余力は？")).toContain("20,000円");
	expect(await ask("expense", "来月旅行に30万円使える？")).toContain(
		"2026-02に初めて280,000円不足",
	);
	expect(await ask("extra", "教育費の積立を月1万円増やしたら？")).toContain("30,000円不足");
	expect(await ask("extra", "教育費の積立を月1万円か3万円増やしたら？")).toContain("1つ");
	expect(await ask("spending", "2025年11月の支出は？")).toContain("未登録");
	expect(observations).toEqual(["available", "empty"]);
	expect(await ask("spending", "無駄遣いは？")).toContain("4か月");
	expect(await ask("spending", "消費支出は？")).toContain("320,000円");
	expect(observations.slice(2)).toEqual(["available", "available"]);
	const statuses: string[] = [];
	const narrowed = await consult(
		p,
		"spending",
		"その内訳を知りたい",
		(result) => statuses.push(result),
		{
			at: Date.parse("2026-01-10"),
			resolvedMonth: "2025-12",
			detail: true,
			factsOnly: true,
		},
	);
	expect(narrowed).toContain("未登録");
	expect(narrowed).not.toContain("320,000円");
	expect(statuses).toEqual(["empty"]);
	expect(await p.web()).toEqual(before);
	await store.saveSpending({
		month: "2025-12",
		version: 0,
		source: "カード",
		complete: true,
		entries: [{ day: "2025-12-03", key: "sample", shop: "架空商店", yen: 5400 }],
	});
	await store.saveSpending({
		month: "2025-11",
		version: 0,
		source: "別カード",
		complete: true,
		entries: [{ day: "2025-11-05", key: "sample", shop: "別カード店", yen: 1300 }],
	});
	const earlier = await ask("spending", "2025年11月の振り返り");
	expect(earlier).toContain("1,300円");
	expect(earlier).not.toMatch(/架空商店|5,400円/);
	const answer = await ask("household", "家計の様子は？");
	expect(answer).toContain("5,400円");
	expect(answer).toContain("80,000円");
	expect(answer).not.toMatch(/前月差|別カード/);
	expect(await ask("spending", "支出を教えて")).toContain("架空商店");
});

it("shares a review topic on the opted-in 15th without exposing the goal or its amount", async () => {
	const store = assetStore(db, "family");
	const clock = () => Date.parse("2026-03-15");
	const web = familyAssets(store, clock);
	const feed = reportSource(store, clock);
	await post({ type: "create", id: crypto.randomUUID(), name: "架空証券", profile });
	await store.saveFunds(
		{
			version: 0,
			goals: [
				{
					id: "g",
					name: "非公開の目的",
					start: "2026-01",
					month: "2026-05",
					initial: 0,
					yen: 123456,
					closed: false,
					confirmed: "2026-03",
					shares: [],
				},
			],
		},
		[],
	);
	expect((await web.web()).review?.topic).toBe("fund");
	expect((await feed.notes("2026-03-15", false)).report).toBe("");
	await web.change("family", {
		type: "settings",
		weekly: false,
		report: true,
		goal: null,
		version: 0,
	});
	const report = (await feed.notes("2026-03-15", false)).report;
	expect(report).toContain("計画より遅れている");
	expect(report).not.toMatch(/非公開の目的|123,?456/);
	const monday = "2026-03-23";
	expect((await feed.notes(undefined, false, monday, true)).suggestion).toBeUndefined();
	await web.change("family", {
		type: "settings",
		report: true,
		weekly: true,
		goal: null,
		version: 1,
	});
	expect((await feed.notes(undefined, false, monday, false)).suggestion).toBeUndefined();
	const missed = await feed.notes(undefined, false, monday, true);
	expect(missed.suggestion?.key).toBe("review/2026-03");
	expect(missed.suggestion?.message).not.toMatch(/非公開の目的|円/);
	expect((await feed.notes("2026-03-01", false)).report).not.toContain("計画より");
});

it("proposes an investigation only for repeated failed imports, without statement data", async () => {
	await runInDurableObject(
		namespace.get(namespace.idFromName(crypto.randomUUID())),
		async (agent) => {
			await lineHarness(agent, async (c) => {
				for (const id of ["71", "72"]) {
					await c.file(id, "paypay.csv", "malformed-private-content");
					await c.process();
					expect(c.latest()?.text).toContain("見出し");
					expect(c.latest()?.text).not.toContain("malformed-private-content");
				}
				const stats = (await agent.briefingStats()).secretary;
				expect(stats?.statementFailures).toBe(2);
				const proposal = investigation(null, () => true, stats);
				expect(proposal?.key).toBe("improvement:statement");
				const request = investigationRequest(true, () => proposal?.key);
				expect(request).toContain("合成した明細");
				expect(JSON.stringify([stats, proposal, request])).not.toContain(
					"malformed-private-content",
				);
				await c.unsend("71");
				const reduced = (await agent.briefingStats()).secretary;
				expect(reduced?.statementFailures).toBe(1);
				expect(investigation(null, () => true, reduced)).toBeUndefined();
			});
		},
	);
});

it("routes an unrelated household request while waiting for an answer in one Decisions call", async () => {
	await runInDurableObject(
		namespace.get(namespace.idFromName(crypto.randomUUID())),
		async (agent) => {
			await lineHarness(agent, async (c) => {
				await c.text("くろちゃん、旅行の相談");
				await c.process("行き先はどこですか？");
				await c.text("前の月の家計をまとめて");
				expect(c.jobs[0]?.followupId).toBeDefined();
				await c.process("", "household");
				expect(c.decisions).toHaveLength(2);
				expect(c.model).toHaveLength(1);
				expect(c.latest()?.text).toContain("先月");
			});
		},
	);
});

it("routes counts, finance help and statement completion through Decisions without saving", async () => {
	const month = shiftMonth(new Date(Date.now() + 32400000).toISOString().slice(0, 7), -1);
	await linePanel.saveSpending({
		month,
		source: "架空カード",
		complete: false,
		version: 0,
		entries: [{ shop: "架空店", day: `${month}-02`, yen: 9123, key: "abc" }],
	});
	await runInDurableObject(
		namespace.get(namespace.idFromName(crypto.randomUUID())),
		async (agent, state) => {
			await lineHarness(agent, async (c) => {
				for (const text of [
					"先月の支出トップ3を見せて",
					"先月の家計を3行でまとめて",
					"先月の家計を三行でまとめて？",
				]) {
					await c.text(`くろちゃん、${text}`);
					await c.process("", "household");
					expect(c.latest()?.text).toContain("9,123円");
				}
				await c.text("くろちゃん、明細を読み込むには？");
				await c.process("", "help");
				expect(c.latest()?.text).toContain("CSV");
				await c.text("くろちゃん、先月の家計案を見たい");
				await c.process("", "draft");
				expect(c.latest()?.text).toContain("家計案");
				await c.text("くろちゃん、前の月はこれで全部なので締めたい");
				await c.process("", "finish");
				const button = c.button("この月を確認済みにする");
				expect((await linePanel.spending(month)).current.complete).toBe(false);
				expect(c.decisions).toHaveLength(6);
				expect(JSON.stringify(c.decisions[0])).not.toMatch(/架空店|9,123/);
				expect(JSON.stringify(c.decisions[1])).toContain("9,123円");
				expect(
					JSON.stringify(state.storage.sql.exec("SELECT text FROM family_outgoing").toArray()),
				).toContain("架空カード");
				await c.press(button);
				expect((await linePanel.spending(month)).current.complete).toBe(true);
				await c.text("カード名は何？");
				expect(c.jobs).toHaveLength(1);
			});
		},
	);
});

it("keeps incomplete money assignments and unsafe card labels out of AI without blocking a simulation", async () => {
	await runInDurableObject(
		namespace.get(namespace.idFromName(crypto.randomUUID())),
		async (agent, state) => {
			await lineHarness(agent, async (c) => {
				for (const text of [
					"先月の手取りは 40万円",
					"生活口座の残高を15万円に更新してほしい",
					"カード名は1234-5678-9012-3456",
				]) {
					await c.text(text);
					expect(c.jobs).toHaveLength(0);
				}
				expect(c.latest()?.text).toContain("カード番号");
				expect(state.storage.sql.exec("SELECT * FROM family_messages").toArray()).toHaveLength(0);
				await c.text("来月の支出が5万円増えたらどうなる？");
				expect(c.jobs).toHaveLength(1);
			});
		},
	);
});

it("SK21 totals both cards and protects ambiguous legacy writes and cross-card replays", async () => {
	const month = "2024-06";
	const shop = "夕凪マート";
	const row = { day: "2024-06-02", key: "a".repeat(64), shop, yen: 3000 };
	const blue = { month, complete: true, entries: [row], source: "青カード", version: 0 };
	const white = {
		...blue,
		cardId: "new",
		source: "白カード",
		complete: false,
		entries: [{ ...row, yen: 1000, key: "b".repeat(64) }],
	};
	const save = (value: unknown) =>
		api.request("/api/spending", {
			method: "POST",
			headers: {
				Origin: "http://localhost",
				"X-Family-Request": "1",
				"Content-Type": "application/json",
			},
			body: JSON.stringify(value),
		});
	const read = (cardId?: string) =>
		api.request("/api/spending", {
			headers: { "X-Family-Month": month, ...(cardId ? { "X-Family-Card": cardId } : {}) },
		});
	expect((await save(blue)).status).toBe(200);
	expect((await read()).status).toBe(200);
	expect((await save({ ...blue, version: 1 })).status).toBe(200);
	expect((await save(white)).status).toBe(200);
	expect((await read()).status).toBe(409);
	expect((await save({ ...blue, version: 2 })).status).toBe(409);
	expect((await save({ ...blue, version: 2, entries: [] })).status).toBe(409);
	expect((await save({ ...white, entries: [row], source: "重複" })).status).toBe(409);
	expect((await save({ ...blue, cardId: "f".repeat(32), version: 2 })).status).toBe(409);
	const together = await panel.spending(month);
	expect(together.total).toBe(4000);
	expect(together.current.complete).toBe(false);
	expect(together.shops).toMatchObject([{ shop, yen: 4000, count: 2 }]);
	expect(together.purposes).toMatchObject([{ name: "用途不明", yen: 4000 }]);
	expect(await (await read("all")).json()).toMatchObject({ total: 4000 });
	const card = together.cards.find((c) => c.source === white.source);
	if (!card?.cardId) throw Error("missing card");
	const target = { ...white, version: 1, cardId: card.cardId, complete: true };
	expect(await (await read(card.cardId)).json()).toMatchObject({
		total: 1000,
		current: { ...target, complete: false },
	});
	expect((await save({ ...target, entries: [row] })).status).toBe(409);
	expect((await save(target)).status).toBe(200);
	expect((await save(target)).status).toBe(409);
	expect((await panel.spending(month)).current.complete).toBe(true);
	expect(await assetPanel(db, "other").saveSpending({ ...target, version: 0 })).toBe("conflict");
});

it("preserves legacy rows, versions, stable card references and later edits on migration replay", async () => {
	// Recreate the pre-upgrade table in this test's isolated database.
	await db.exec("DELETE FROM spending_cards_migration");
	await db.exec("DROP TABLE family_asset_spending");
	await db.exec(spendingMigration.replaceAll("\n", " "));
	const old = db.prepare("INSERT INTO family_asset_spending VALUES(?,?,?,?,?,?)");
	const entries = JSON.stringify([
		{ day: "2023-01-10", shop: "架空", yen: 765, key: "old-id", necessary: true },
	]);
	await db.batch([
		old.bind("old", "2023-01", 5, "PayPay", 1, entries),
		old.bind("old", "2023-02", 1, "ＰａｙＰａｙ カード", 0, "[]"),
		old.bind("old", "2023-03", 2, "別カード", 0, "[]"),
		old.bind("other", "2023-01", 1, "PayPay", 1, entries),
	]);
	const migrate = () => db.exec(spendingCards.replaceAll("\n", " "));
	await migrate();
	// Old Worker upserts report a conflict during the migration/deployment gap.
	const late = await db
		.prepare(
			"INSERT INTO family_asset_spending VALUES(?,?,?,?,?,?) ON CONFLICT(group_id,month) DO UPDATE SET version=excluded.version",
		)
		.bind("old", "2023-01", 6, "旧カード", 1, entries)
		.run();
	expect(late.meta.changes).toBe(0);
	const store = assetStore(db, "old");
	const [jan, feb, mar] = await store.spending("2023-01", "2023-03");
	if (!jan?.cardId) throw Error("missing migrated row");
	expect(jan).toMatchObject({
		source: "PayPay",
		version: 5,
		complete: true,
		entries: JSON.parse(entries),
	});
	expect(feb?.cardId).toBe(jan.cardId);
	expect(feb?.source).toBe("ＰａｙＰａｙ カード");
	expect(
		(await db.prepare("SELECT verified FROM spending_cards_migration").first())?.verified,
	).toBe(1);
	expect(
		await store.saveSpending({
			...jan,
			cardId: "new",
			version: 0,
			source: "PayPayカード",
			entries: [],
		}),
	).toBe(false);
	expect(mar?.cardId).not.toBe(jan.cardId);
	expect((await assetStore(db, "other").spending("2023-01", "2023-01"))[0]?.cardId).not.toBe(
		jan.cardId,
	);
	expect(await store.saveSpending({ ...jan, entries: [] })).toBe(true);
	const updated = await store.spending("2023-01", "2023-03");
	expect(updated[0]).toMatchObject({ version: 6, entries: [] });
	await migrate();
	expect(await store.spending("2023-01", "2023-03")).toEqual(updated);
});

it("SK21 shares the approved rule across cards from June only, without modifying imported rows", async () => {
	const group = "scenario";
	const store = assetStore(db, group);
	const card = (month: string, source: string, yen: number) =>
		store.saveSpending({
			month,
			source,
			version: 0,
			cardId: "new",
			complete: true,
			entries: [{ day: `${month}-01`, shop: "夕凪マート", yen, key: source }],
		});
	const view = familyAssets(store, () => Date.parse("2031-08-02T08:00:00+09:00"));
	expect(await card("2031-05", "青カード", 2000)).toBe(true);
	expect(await card("2031-06", "青カード", 3000)).toBe(true);
	expect(await card("2031-06", "白カード", 1000)).toBe(true);
	const rows = await store.spending("2031-05", "2031-06");
	const first = await view.spending("2031-06");
	expect(first.total).toBe(4000);
	expect(first.previous).toBeNull();
	expect(first.purposes).toMatchObject([{ name: "用途不明", yen: 4000 }]);
	await saveRule(
		db,
		group,
		{
			type: "rule",
			source: "approved",
			description: "夕凪マートは6月から食料品",
			previous: null,
			rule: {
				kind: "purpose",
				target: "夕凪マート",
				label: "食料品",
				from: "2031-06-01",
				through: "2099-12-31",
			},
		},
		Date.now(),
	);
	const june = (await view.monthlyReview("2031-06")).cards;
	expect(june.total).toBe(4000);
	expect(june.purposes).toMatchObject([{ name: "食料品", yen: 4000 }]);
	expect(june.shops).toEqual((await view.spending("2031-06")).shops);
	expect((await view.spending("2031-05")).purposes).toMatchObject([
		{ name: "用途不明", yen: 2000 },
	]);
	expect(await store.spending("2031-05", "2031-06")).toEqual(rows);
	const white = june.cards.find((c) => c.source === "白カード")?.cardId;
	if (!white) throw Error("missing card");
	expect(await card("2031-07", "白カード", 800)).toBe(true);
	const july = await view.spending("2031-07", white);
	expect(july.purposes).toMatchObject([{ name: "食料品", yen: 800 }]);
	expect(july.previous).toBe(1000);
	expect((await view.spending("2031-07")).previous).toBeNull();
	const summary = await consult(view, "spending", "2031年6月の支出", undefined, {
		at: Date.parse("2031-08-02T08:00:00+09:00"),
	});
	expect(summary).toContain("4,000円");
	expect(summary).toContain("白カード（確認済み）1,000円");
});

it("LINE asks which card to mark complete and commits only the chosen version", async () => {
	const month = shiftMonth(new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 7), -1);
	await runInDurableObject(
		namespace.get(namespace.idFromName(crypto.randomUUID())),
		async (agent) => {
			await lineHarness(agent, async (c) => {
				for (const [name, amount] of [
					["青カード", 3000],
					["白カード", 1000],
				] as const) {
					await c.file(
						String(amount),
						"sample.csv",
						`利用日,利用店名,利用金額\n${month}-01,夕凪マート,${amount}`,
					);
					await c.process();
					await c.text(`カード名は${name}`);
					expect(c.latest()?.text).toContain(name);
					await c.press(c.button("登録する"));
				}
				await c.text("くろちゃん、先月の明細はこれで全部");
				await c.process("", "finish");
				expect(c.latest()?.text).toContain("どのカード");
				await c.text("カード名は白カード");
				expect(c.latest()?.text).toContain("1,000");
				const button = c.button("この月を確認済みにする");
				await c.press(button, "b");
				expect((await linePanel.spending(month)).cards.every((x) => !x.complete)).toBe(true);
				await c.press(button);
				const result = await linePanel.spending(month);
				expect(result.total).toBe(4000);
				expect(result.current.complete).toBe(false);
				expect(result.cards.find((x) => x.source === "白カード")).toMatchObject({
					complete: true,
					version: 2,
				});
				expect(result.cards.find((x) => x.source === "青カード")).toMatchObject({
					complete: false,
					version: 1,
				});
			});
		},
	);
});

it("rejects inconsistent copies, resumes a partial copy with the same IDs, and only verifies complete imports", async () => {
	await db.exec("DROP TABLE family_asset_spending");
	await db.exec("DELETE FROM spending_cards_migration");
	await db.exec(spendingMigration.replaceAll("\n", " "));
	const id = "a".repeat(32);
	await db.exec(
		"INSERT INTO family_asset_spending VALUES ('g','2023-05',7,'PayPay',0,'[]'),('g','2023-06',4,'PayPayカード',1,'[]')",
	);
	await db.prepare("INSERT INTO family_asset_cards VALUES ('g',?,'PayPayカード')").bind(id).run();
	await db
		.prepare("INSERT INTO family_asset_spending_cards VALUES ('g','2023-05',?,9,'PayPay',0,'[]')")
		.bind(id)
		.run();
	const migrate = () => db.exec(spendingCards.replaceAll("\n", " "));
	await expect(migrate()).rejects.toThrow();
	expect(await db.prepare("SELECT * FROM spending_cards_migration").first()).toBeNull();
	await db.exec("UPDATE family_asset_spending_cards SET version=7 WHERE month='2023-05'");
	await migrate();
	const store = assetStore(db, "g");
	expect(await store.spending("2023-05", "2023-06")).toMatchObject([
		{ month: "2023-05", version: 7, cardId: id, source: "PayPay" },
		{ month: "2023-06", version: 4, cardId: id, source: "PayPayカード" },
	]);
	expect(await db.prepare("SELECT verified FROM spending_cards_migration").first("verified")).toBe(
		1,
	);
});
it("keeps emptied drafts editable without blocking other comparisons, including confirmed zero usage", async () => {
	const store = assetStore(db, "family");
	const add = (
		month: string,
		source: string,
		cardId: string,
		version = 0,
		complete = true,
		amount = 0,
	) =>
		store.saveSpending({
			month,
			source,
			cardId,
			version,
			complete,
			entries: amount ? [{ day: `${month}-01`, shop: "夕凪マート", key: source, yen: amount }] : [],
		});
	expect(await add("2023-05", "PayPay", "new", 0, true, 500)).toBe(true);
	expect(await add("2023-05", "青カード", "new", 0, false, 900)).toBe(true);
	const initial = (await panel.spending("2023-05")).cards;
	const paypay = initial.find((c) => c.source === "PayPay")?.cardId;
	const blue = initial.find((c) => c.source === "青カード")?.cardId;
	if (!paypay || !blue) throw Error("missing card IDs");
	expect(await add("2023-06", "PayPayカード", blue)).toBe(false);
	expect(await add("2023-06", "PayPayカード", paypay)).toBe(true);
	expect(await add("2023-06", "paypaycard", "new")).toBe(false);
	expect((await panel.spending("2023-06")).previous).toBeNull();
	expect(await add("2023-05", "青カード", blue, 1, false)).toBe(true);
	expect((await panel.spending("2023-05")).current.complete).toBe(true);
	expect(await panel.spending("2023-06")).toMatchObject({
		total: 0,
		previous: 500,
		current: { cardId: paypay, complete: true },
	});
	expect((await panel.monthlyReview("2023-06")).cards.previous).toBe(500);
	expect((await panel.spending("2023-05", blue)).current).toMatchObject({
		version: 2,
		entries: [],
	});
	expect(await add("2023-05", "青カード", "new", 0, true, 900)).toBe(false);
	expect(await add("2023-05", "青カード", blue, 1, true, 900)).toBe(false);
	expect(await add("2023-05", "青カード", blue, 2, true, 900)).toBe(true);
	expect((await panel.spending("2023-06")).previous).toBeNull();
});

it("separates two-month comparisons from optional classification estimates", async () => {
	const store = assetStore(db, "comparison-only");
	const at = Date.parse("2031-08-07");
	const panel = familyAssets(store, () => at);
	for (const month of ["2031-06", "2031-07"]) {
		await store.saveSpending({
			month,
			version: 0,
			source: "橙カード",
			complete: true,
			entries: Array.from({ length: 12 }, (_, i) => ({
				day: `${month}-08`,
				key: `${month}-${i}`,
				shop: "夕空堂",
				yen: month === "2031-06" ? 300 : 500,
			})),
		});
	}
	const text = "7月と6月の利用額を比べて";
	const result = await consult(panel, "spending", text, undefined, {
		at,
		compare: true,
		detail: true,
	});
	expect(result).toContain("6,000円");
	expect(result).toContain("2,400円");
	expect(result).not.toContain("ここを分類できれば");
	const review = await consult(panel, "spending", "7月の支出", undefined, { at, detail: true });
	expect(review).toContain("ここを分類できれば");
});
