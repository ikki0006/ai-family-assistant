import { expect, it } from "vitest";
import { fundView, progress } from "../../src/domain/assets/funds";
const goal = {
	id: "g",
	name: "入学",
	yen: 3000000,
	start: "2026-01",
	initial: 1200000,
	month: "2031-01",
	confirmed: "2027-01",
	closed: false,
	shares: [
		{ id: "a", yen: 1000000 },
		{ id: "b", yen: 500000 },
	],
};
it("keeps original plan and catches up across years, without dividing by zero", () => {
	expect(progress(goal, "2027-01")).toMatchObject({
		planned: 1560000,
		held: 1500000,
		monthly: 31250,
	});
	expect(progress(goal, "2031-01").monthly).toBeNull();
	expect(progress({ ...goal, yen: 1500000 }, "2031-02").monthly).toBe(0);
	expect(progress({ ...goal, yen: 1500001 }, "2030-11").monthly).toBe(1);
	expect(fundView({ version: 1, goals: [goal] }, [], "2027-01").monthly).toBeNull();
});
