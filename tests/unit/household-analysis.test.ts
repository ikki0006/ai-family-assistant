import { expect, it } from "vitest";
import { allocate } from "../../src/domain/assets/allocation";
import { comparedPeriod } from "../../src/domain/assets/statement-comparison";
it("moves later goals behind early deadlines without spending assigned balances twice", () => {
	const goals = [
		{ name: "教育", month: "2031-12", status: { held: 240000, missing: 120000, monthly: 20000 } },
		{ name: "修繕", month: "2031-09", status: { held: 210000, missing: 90000, monthly: 30000 } },
	];
	const copy = structuredClone(goals);
	const plan = allocate("2031-06", goals, 40000);
	expect(plan?.names).toEqual(["修繕", "教育"]);
	expect(plan?.phases).toEqual([
		{ from: "2031-07", through: "2031-09", amounts: [30000, 10000], balances: [300000, 270000] },
		{ from: "2031-10", through: "2031-12", amounts: [0, 30000], balances: [300000, 360000] },
	]);
	expect(allocate("2031-06", goals, 30000)).toMatchObject({
		extra: 5000,
		shortage: 30000,
		total: 210000,
	});
	expect(goals).toEqual(copy);
});
it("compares only like coverage and separates gross spending and refunds", () => {
	const statement = (month: string, complete: boolean, amounts: number[]) => ({
		month,
		version: 1,
		source: "青",
		complete,
		entries: amounts.map((yen, i) => ({
			yen,
			key: String(i),
			day: `${month}-${i === 0 ? "10" : "23"}`,
			shop: "架空店",
		})),
	});
	const prior = statement("2031-04", true, [12000, 18000]);
	const current = statement("2031-05", false, [14000]);
	expect(comparedPeriod([prior, current], current.month, "2031-05-15")).toMatchObject({
		partial: true,
		day: 15,
		prior: { net: 12000 },
		now: { net: 14000 },
	});
	expect(
		comparedPeriod([{ ...prior, source: "別" }, current], current.month, "2031-05-15")?.prior,
	).toBeUndefined();
	const short = statement("2031-02", true, [4500]);
	const march = statement("2031-03", true, [5000]);
	const later = comparedPeriod([short, march], march.month, "2031-04-01", 30);
	expect(later?.earlier?.day).toBe(28);
	expect(
		comparedPeriod([short, { ...march, complete: false }], march.month, "2031-03-30")?.day,
	).toBe(later?.earlier?.day);
	expect(
		comparedPeriod([{ ...short, source: "別" }, march], march.month, "2031-04-01", 30)?.earlier,
	).toBeUndefined();
	const refund = statement(current.month, true, [72000, -2000]);
	expect(comparedPeriod([refund], refund.month, "2031-06-01")?.now).toMatchObject({
		gross: 72000,
		refund: 2000,
		net: 70000,
	});
});
