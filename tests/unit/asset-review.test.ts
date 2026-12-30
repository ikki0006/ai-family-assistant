import { expect, it } from "vitest";
import { fundView } from "../../src/domain/assets/funds";
import { householdView } from "../../src/domain/assets/household";
import { planReview, spendingReview } from "../../src/domain/assets/review";
import { shiftMonth, spendingView } from "../../src/domain/assets/spending";

const now = "2026-03";
const goal = {
	id: "g",
	name: "修繕",
	yen: 120000,
	start: "2026-01",
	month: "2027-01",
	shares: [],
	initial: 0,
	closed: false,
	confirmed: now,
};
const rows = [1, 2].map((i) => ({
	month: shiftMonth(now, -i),
	version: 1,
	income: 100000,
	consumption: 99000,
	principal: 0,
}));
const card = [1, 2, 3, 4].map((i) => ({
	month: shiftMonth(now, -i),
	version: 1,
	source: "例",
	complete: true,
	entries: Array.from({ length: i === 1 ? 2 : 1 }, (_, j) => ({
		key: String(j),
		day: `${shiftMonth(now, -i)}-01`,
		shop: "売店",
		yen: 300,
	})),
}));
function check(goals: (typeof goal)[], data = rows, purchases = card) {
	const funds = fundView({ goals, version: 1 }, [], now);
	return (
		planReview(funds, householdView(data, funds)) ??
		spendingReview("2026-02", spendingView(purchases, "2026-02", now))
	);
}
it("prioritizes the nearest confirmed delayed goal over a shortfall and higher spending", () => {
	expect(check([goal])?.reason).toContain("20,000円");
	expect(check([goal, { ...goal, id: "h", month: now }])?.reason).toContain("期限");
	expect(check([{ ...goal, confirmed: "2026-02" }], rows, [])).toBeNull();
});
it("only suggests revisiting positive contributions after two consecutive shortfalls", () => {
	const start = { ...goal, start: now };
	expect(check([start])?.title).toBe("積み立ての負担");
	expect(check([start], rows.slice(1), [])).toBeNull();
	expect(
		check(
			[start],
			rows.map((r) => ({ ...r, consumption: 0 })),
			[],
		),
	).toBeNull();
	expect(
		check(
			[{ ...goal, closed: true }],
			rows.map((r) => ({ ...r, income: 0 })),
			[],
		),
	).toBeNull();
});
it("compares the last closed month with three verified months on the same card", () => {
	expect(check([])?.action).toContain("300円");
	expect(check([], [], card.slice(0, 3))).toBeNull();
	expect(
		check(
			[],
			[],
			card.map((r, i) => ({ ...r, complete: i !== 1 })),
		),
	).toBeNull();
	expect(
		check(
			[],
			[],
			card.map((r, i) => ({ ...r, source: i === 2 ? "別" : "例" })),
		),
	).toBeNull();
});

it("prefers a repeated increase over a larger isolated purchase, excluding refunds", () => {
	const months = card.map((c, i) => ({
		...c,
		entries: [
			{
				...c.entries[0],
				day: `${c.month}-01`,
				key: "a",
				shop: "定期利用",
				yen: [9500, 5000, 2000, 1000][i] ?? 0,
			},
			{ day: `${c.month}-01`, key: "b", shop: "一度だけ", yen: i === 0 ? 30000 : 100 },
		],
	}));
	const view = () => spendingView(months, "2026-02", now);
	expect(view().suggestion?.shop).toBe("定期利用");
	expect(spendingReview("2026-02", view())?.reason).toContain("2か月続けて");
	months[1]?.entries.push({ key: "c", day: "2026-01-03", shop: "定期利用", yen: -50 });
	expect(view().suggestion?.shop).toBe("一度だけ");
});
