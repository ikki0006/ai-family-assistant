import { expect, it } from "vitest";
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
		mine: true,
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
