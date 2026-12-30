import { monthIndex } from "./asset-forecast";
import type { Portfolio } from "./assets";
type Funds = Portfolio["funds"];
export type Assumptions = {
	income: number;
	living: number;
	fixed: number;
	inflation: number;
	growth: number;
};

export function timeline(goals: Funds["goals"]) {
	const years = new Map<string, Funds["goals"]>();
	for (const g of [...goals].sort((a, b) => a.month.localeCompare(b.month))) {
		const year = g.month.slice(0, 4);
		const group = years.get(year) ?? [];
		group.push(g);
		years.set(year, group);
	}
	return [...years].map(([year, items]) => ({
		year,
		items,
		total: items.reduce((n, g) => n + BigInt(g.yen), 0n),
	}));
}
function sumDue(funds: Funds) {
	const due = new Map<number, number>();
	const now = monthIndex(funds.month);
	for (const g of funds.goals) {
		if (!g.status) throw Error("全目的の残高と配分を確認してください。");
		const step = Math.max(0, monthIndex(g.month) - now);
		if (step > 1200) throw Error("試算できる期間は100年以内です。");
		const yen = (due.get(step) ?? 0) + g.status.missing;
		if (!Number.isSafeInteger(yen)) throw Error("計算できる金額を超えました。");
		due.set(step, yen);
	}
	return due;
}
function safe(n: number) {
	if (!Number.isSafeInteger(n)) throw Error("計算できる金額を超えました。前提を見直してください。");
	return n;
}
function factor(percent: number) {
	if (!Number.isFinite(percent) || percent < -20 || percent > 20)
		throw Error("年率は−20〜20%で入力してください。");
	return 1 + percent / 100;
}
// Whole-year costs can land exactly on half a yen. Round the decimal rate once, in tenths of a percent.
function livingCost(input: Assumptions, prices: number, months: number) {
	if (months % 12 !== 0) return safe(Math.round(input.living * prices ** (months / 12)));
	const years = BigInt(months / 12);
	const denominator = 1000n ** years;
	const numerator = BigInt(input.living) * BigInt(1000 + Math.round(input.inflation * 10)) ** years;
	return safe(Number((numerator + denominator / 2n) / denominator));
}
// Existing allocations are reserved for their own deadlines. Only future surplus earns returns.
export function project(funds: Funds, input: Assumptions) {
	const due = sumDue(funds);
	const now = monthIndex(funds.month);
	const last = Math.max(0, ...due.keys());
	const growth = factor(input.growth) ** (1 / 12);
	const prices = factor(input.inflation);
	let balance = 0;
	const years = new Map<number, { year: number; end: number; minimum: number; need: number }>();
	let first = "";
	for (let i = 0; i <= last; i++) {
		const year = Math.floor((now + i) / 12);
		const month = ((now + i) % 12) + 1;
		if (i > 0) {
			const living = livingCost(input, prices, i - 1);
			const base = balance > 0 ? safe(Math.round(balance * growth)) : balance;
			balance = safe(base + safe(input.income - safe(living + input.fixed)));
		}
		const need = due.get(i) ?? 0;
		balance = safe(balance - need);
		if (balance < 0 && !first) first = `${year}-${String(month).padStart(2, "0")}`;
		const prior = years.get(year);
		years.set(year, {
			year,
			end: balance,
			minimum: Math.min(prior?.minimum ?? balance, balance),
			need: safe((prior?.need ?? 0) + need),
		});
	}
	return { first, years: [...years.values()] };
}
