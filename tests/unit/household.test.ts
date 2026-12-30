import { expect, it } from "vitest";
import { fundView } from "../../src/domain/assets/funds";
import { cashResult, householdView } from "../../src/domain/assets/household";
const row = { month: "2025-12", version: 1, income: 400000, consumption: 340000, principal: 0 };
it("does not treat missing inputs as zero, or assume a rate without income", () => {
	expect(cashResult({ ...row, income: null })).toBeNull();
	expect(cashResult({ ...row, consumption: null })).toBeNull();
	expect(cashResult({ ...row, income: 0 })).toEqual({ savings: -340000, rate: null });
	expect(cashResult({ ...row, income: 200000 })?.rate).toBe("-70.0");
});
it("separates the previous household surplus from future monthly requirements", () => {
	const goal = {
		id: "g",
		name: "架空",
		initial: 0,
		start: "2026-01",
		month: "2026-11",
		yen: 400000,
		shares: [],
		closed: false,
		confirmed: "2026-01",
	};
	const view = fundView({ version: 1, goals: [goal] }, [], "2026-01");
	const result = householdView([row], view);
	expect(result[0]).toMatchObject({
		month: "2025-12",
		result: { savings: 60000, rate: "15.0" },
		difference: "20000",
	});
	expect(householdView([row], { ...view, monthly: null })[0]?.difference).toBeNull();
	expect(householdView([{ ...row, principal: 60000, consumption: 320000 }], view)[0]).toMatchObject(
		{ available: "20000", difference: "-20000" },
	);
	expect(householdView([{ ...row, principal: null }], view)[0]?.difference).toBeNull();
	expect(result[1]?.result).toBeNull();
});
it("can show rising net worth beside a deficit for the same completed month", () => {
	const funds = fundView({ version: 0, goals: [] }, [], "2026-01");
	const account = {
		id: "a",
		version: 1,
		name: "架空",
		head: 3,
		profile: {
			category: "株式",
			liquid: "売却・出金が必要",
			plan: "通常",
			bank: "",
			holder: "",
			included: true,
		} as const,
		history: [
			{ seq: 3, yen: 900000, at: "2026-01-02T00:00:00Z", details: null },
			{ seq: 2, yen: 1100000, at: "2025-12-02T00:00:00Z", details: null },
			{ seq: 1, yen: 1000000, at: "2025-11-02T00:00:00Z", details: null },
		],
	};
	const read = () => householdView([{ ...row, consumption: 420000 }], funds, [account])[0];
	expect(read()).toMatchObject({ netChange: "100000", result: { savings: -20000 } });
	account.history.pop();
	expect(read()?.netChange).toBeNull();
});
