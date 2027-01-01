import { expect, it } from "vitest";
import { mentionsRecordedShop } from "../../src/application/balances/asset-report";
import { summarize } from "../../src/domain/assets/summary";
import type { Account, Part } from "../../src/domain/assets/value";
const bank: Part = { category: "預貯金", liquid: "すぐ使える", plan: "通常", yen: 180 };
const fund: Part = { category: "投資信託", liquid: "売却・出金が必要", plan: "NISA", yen: 480 };
function account(...parts: Part[]): Account {
	return {
		id: "x",
		version: 1,
		head: 1,
		name: "架空",
		profile: { ...bank, bank: "", holder: "", included: true, ...parts[0] },
		history: [
			{
				seq: 1,
				at: "2025-12-31T15:00:00.000Z",
				yen: parts.reduce((s, p) => s + p.yen, 0),
				details: { parts, fx: null },
			},
		],
	};
}
const now = "2026-01-02T00:00:00.000Z";
it("counts brokerage once and separates restricted retirement money, deposits, and debts", () => {
	const rows = [
		account(bank),
		account(fund, { ...fund, plan: "通常", yen: 220 }),
		account({ ...fund, plan: "企業型DC", liquid: "引き出し制限あり", yen: 120 }),
		account({ ...bank, category: "借入", liquid: "対象外", yen: -300 }),
	];
	const s = summarize(rows, now);
	expect(s).toMatchObject({ total: "1000", ready: "180", liability: "300", delta: null });
	expect(s.trend[0]).toMatchObject({ month: "2026-01", complete: true, net: "700" });
	expect(s.plan).toContainEqual({ name: "NISA", yen: "480" });
	expect(s.trend[1]?.net).toBeNull();
});
it("uses JST, distinguishes zero, stale and missing, and withholds incomparable differences", () => {
	const a = account({ ...bank, yen: 0 });
	a.history.push({ seq: 0, at: "2025-12-31T14:59:59.999Z", yen: 100, details: null });
	expect(summarize([a], now).delta).toBe("-100");
	const b = account(bank);
	b.history = [];
	expect(summarize([b], now).trend[0]?.net).toBeNull();
	expect(summarize([a, b], now).delta).toBeNull();
	expect(summarize([a], "2026-02-01T00:00:00Z").trend[0]).toMatchObject({
		net: "0",
		complete: false,
	});
});
import { validEntry } from "../../src/domain/assets/value";
it("protects pension deposits and surfaces mistaken liability signs", () => {
	const a = account(bank);
	if (!a.profile) throw Error();
	a.profile.plan = "米国401(k)";
	a.profile.liquid = "引き出し制限あり";
	expect(
		validEntry(
			{ ...a, key: "k", at: now, yen: 180, details: { parts: [bank], fx: null } },
			a.profile,
			Date.parse(now),
		),
	).toBe(false);
	expect(summarize([a], now).ready).toBe("0");
	a.profile.category = "借入";
	expect(summarize([a], now).invalid).toEqual([a.id]);
});

import { assetAnswer, monthlyReport } from "../../src/application/balances/asset-report";
import { goalProgress } from "../../src/domain/assets/summary";
it("reports only confirmed comparisons and withholds progress until the whole family has updated", () => {
	const a = account(bank);
	const goal = { month: "2026-04", yen: 181 };
	a.history.push({ seq: 0, at: "2025-12-05T00:00:00Z", yen: 170, details: null });
	const report = (date: string) => {
		const summary = summarize([a], date);
		return {
			summary,
			settings: { weekly: false, report: true, version: 1, goal },
			accounts: [a],
			progress: goalProgress(goal, summary.trend[0]),
		};
	};
	const data = report(now);
	expect(data.progress).toEqual({ percent: "99", remaining: "1" });
	expect(assetAnswer(data, "summary")).toContain("+10円");
	expect(assetAnswer(data, "goal")).toContain("あと1円");
	expect(assetAnswer(data, "liquidity")).toContain("180円");
	expect(assetAnswer(data, "breakdown")).toContain("預貯金");
	const feb = report("2026-02-01T00:00:00Z");
	expect(feb.progress).toBeNull();
	expect(monthlyReport(feb, "2026-02-01")).toContain("+10円");
	expect(monthlyReport(feb, "2026-02-15")).toContain("暫定");
	expect(monthlyReport(feb, "2026-02-15")).not.toContain("+10円");
	expect(assetAnswer(feb, "updates")).toContain("架空");
	expect(assetAnswer(feb, "liquidity")).not.toContain("180円");
	expect(monthlyReport(feb, "2026-02-25")).toContain("未確認");
	expect(monthlyReport(feb, "2026-02-25")).not.toMatch(/架空|円/);
	expect(monthlyReport(data, "2026-01-25")).toBe("");
	feb.settings.report = false;
	expect(monthlyReport(feb, "2026-02-25")).toBe("");
	expect(monthlyReport(feb, "2026-02-01")).toBe("");
	expect(monthlyReport(feb, "2026-02-15")).toBe("");
	a.profile.included = false;
	expect(assetAnswer(report(now), "updates")).not.toContain("架空");
});

it("uses the latest JST period snapshot for assets and debt without summing years or including hidden accounts", () => {
	const a = account(bank, fund);
	a.history.push({ at: "2025-12-31T14:59:59.999Z", yen: 150, seq: 0, details: null });
	const debt = account({ ...bank, category: "借入", liquid: "対象外", yen: -300 });
	debt.id = "loan";
	const hidden = account({ ...bank, yen: 77777 });
	hidden.id = "outside";
	hidden.profile.included = false;
	const s = summarize([a, debt, hidden], now);
	expect(s.annual).toHaveLength(5);
	expect(s.annual[0]).toEqual(s.trend[0]);
	expect(s.trend[0]).toMatchObject({
		net: "360",
		balances: [
			{ id: "x", yen: "660", confirmed: true },
			{ id: "loan", yen: "-300", confirmed: true },
		],
		category: [
			{ name: "預貯金", yen: "180" },
			{ name: "投資信託", yen: "480" },
		],
	});
	expect(s.annual[1]).toMatchObject({
		month: "2025-12",
		net: "150",
		complete: false,
		category: [{ name: "未分類", yen: "150" }],
	});
	expect(s.annual[2]?.net).toBeNull();
	expect(JSON.stringify(s.annual)).not.toContain("outside");
	const stale = summarize([a], "2026-02-01T00:00:00Z");
	expect(stale.trend[0]?.balances).toEqual([{ id: "x", yen: "660", confirmed: false }]);
});

import { forecast } from "../../web/src/application/asset-forecast";
it("shows a goal scenario only for a future unmet target and consecutive confirmed months", () => {
	const rows = [
		{ month: "2026-01", net: "660", complete: true },
		{ month: "2025-12", net: "654", complete: true },
		{ month: "2025-11", net: "650", complete: true },
	];
	const goal = { month: "2026-05", yen: 671 };
	expect(forecast(rows, goal)).toMatchObject({
		required: 3n,
		estimate: { monthly: 5n, projected: 680n, reached: "2026年4月" },
	});
	expect(forecast(rows.slice(0, 2), goal)).toEqual({ required: 3n, estimate: null });
	expect(
		forecast(
			rows.map((r, i) => ({ ...r, complete: i !== 1 })),
			goal,
		)?.estimate,
	).toBeNull();
	expect(
		forecast(
			rows.map((r, i) => ({ ...r, complete: i !== 0 })),
			goal,
		),
	).toBeNull();
	expect(forecast(rows, { ...goal, month: "2026-01" })).toBeNull();
	expect(forecast(rows, { ...goal, yen: 630 })).toBeNull();
	const negative = rows.map((r, i) => ({ ...r, net: String(-100 + i * 20) }));
	expect(forecast(negative, goal)).toMatchObject({
		required: 193n,
		estimate: { projected: -180n, reached: null },
	});
});

import { allocationShares } from "../../web/src/application/assets";
it("keeps the displayed allocation at 100% across rounding ties without inventing shares at zero", () => {
	const shares = allocationShares(["a", "b", "c"].map((name) => ({ name, yen: "1" })));
	expect([...shares.values()]).toEqual([33.4, 33.3, 33.3]);
	expect(allocationShares([{ name: "a", yen: "0" }]).size).toBe(0);
});

const monday = "2027-01-04T00:00:00.000Z";
function linked(part: Part, values: number[]) {
	const a = account(part);
	a.linked = true;
	a.history = values.map((yen, i) => {
		const at = new Date(Date.parse("2027-01-02T15:00:00Z") - i * 604800000).toISOString();
		return {
			yen,
			seq: 4 - i,
			at,
			details: null,
			sync: { version: a.version, observed: at, updated: null },
		};
	});
	return a;
}
it("compares only consecutive JST Sundays and separates net changes from accessible funds", () => {
	const cash = linked(bank, [27, 28, 29, 30]);
	const funds = linked(fund, [66, 64, 62, 60]);
	const unknown = linked({ ...bank, liquid: "未確認" }, [10, 10, 10, 10]);
	const excluded = linked(bank, [8]);
	excluded.profile.included = false;
	const rows = [cash, funds, unknown, excluded, account(bank)];
	expect(summarize(rows, monday).weekly).toMatchObject({
		count: 3,
		excluded: 2,
		current: { day: "2027-01-03", net: "103", ready: "27", unknown: 1 },

		delta: "1",
		previous: { day: "2026-12-27" },
	});
	expect(summarize([cash, funds], monday)).toMatchObject({
		ready: "27",
		weekly: { previous: { ready: "28" }, delta: "1" },
	});
	cash.history.splice(1, 1);
	expect(summarize(rows, monday).weekly).toMatchObject({
		delta: null,
		previous: { missing: 1 },
		current: { ready: "27" },
	});
});
it("does not assign old, unknown, weekday, or wrong-sign balances to the current scope", () => {
	const cash = linked(bank, [0, 1, 2, 3]);
	const manual = account(bank);
	const legacy = linked(bank, [4]);
	const first = legacy.history[0];
	if (!first?.sync) throw Error();
	first.sync.version = null;
	const weekday = linked(bank, [2]);
	const item = weekday.history[0];
	if (!item?.sync) throw Error();
	item.sync.observed = monday;
	expect(
		summarize([cash, manual, legacy, weekday, linked(bank, [-2])], monday).weekly,
	).toMatchObject({ current: { count: 1, ready: "0", missing: 3 }, delta: null });
	cash.version++;
	expect(summarize([cash], monday)).toMatchObject({
		ready: null,
		weekly: { current: { net: null }, delta: null },
	});
});
it("retains precision and ignores prior allocations for synced totals", () => {
	const large = linked(bank, [Number.MAX_SAFE_INTEGER, 0]);
	const second = linked(bank, [10, 0]);
	expect(summarize([large, second], monday).weekly?.delta).toBe("9007199254741001");
	expect(
		summarize([linked({ ...fund, liquid: "すぐ使える" }, [900])], monday).weekly?.current.ready,
	).toBeNull();
});
it("does not turn unknown liquidity into zero when a liability is present", () => {
	const liability = linked({ ...bank, category: "カード未払", liquid: "対象外" }, [-1]);
	const unknown = linked({ ...bank, liquid: "未確認" }, [100]);
	expect(summarize([liability, unknown], monday).weekly?.current).toMatchObject({
		net: "99",
		ready: null,
		unknown: 1,
	});
	const negative = linked({ ...bank, category: "未分類", liquid: "未確認" }, [-1, -2, -3, -4]);
	expect(summarize([linked(bank, [1, 2, 3, 4]), negative], monday).weekly?.current.ready).toBe("1");
});

it("answers weekly LINE questions using only the current linked scope without bridging gaps", () => {
	const answer = (...accounts: Account[]) =>
		assetAnswer(
			{
				accounts,
				summary: summarize(accounts, monday),
				settings: { version: 0, weekly: false, report: false, goal: null },
				progress: null,
			},
			"weekly",
		);
	const deposit = linked(bank, [3000, 2000]);
	const complete = answer(deposit, account(fund));
	expect(complete).toContain("2026-12-27 → 2027-01-03");
	expect(complete).toContain("前週差　+1,000円");
	expect(complete).toContain("取得時点の記録");
	expect(complete).not.toMatch(/480|架空/);
	expect(answer(linked(bank, [2000, 2000]))).toContain("前週差　0円");
	expect(answer(account(bank))).toContain("連携口座がありません");
	const partial = answer(deposit, linked(fund, [400]));
	expect(partial).toContain("前週1件");
	expect(partial).not.toContain("前週差　");
	const first = answer(linked(bank, [2000]));
	expect(first).toContain("前週差はまだ分かりません");
	expect(first).not.toMatch(/前週差　|[+-]2,000/);
	expect(answer(linked(bank, []))).not.toContain("円");
});

it("offers only a name match from the requested statement month", async () => {
	const store = {
		spendingSummary: async () => [
			{
				month: "2031-04",
				source: "test",
				complete: true,
				totals: ["ＡＩ", "23", "架空店"].map((shop) => ({ shop, count: 1, yen: 100, refund: 0 })),
			},
		],
	};
	const match = (text: string) => mentionsRecordedShop(store, text, Date.parse("2031-06-15"));
	expect(await match("4月のaiのこと")).toBe(true);
	expect(await match("4月の架空店")).toBe(true);
	for (const text of ["4月のmail", "4月23日", "5月の架空店", "架空店", "4月と5月の架空店"])
		expect(await match(text)).toBe(false);
});
