import { expect, it } from "vitest";
import { project } from "../../shared/life-plan";
import { timeline } from "../../web/src/application/life-plan";
function goal(month: string, missing: number) {
	return {
		month,
		shares: [],
		id: month,
		name: "架空",
		start: "2025-12",
		yen: missing + 50000,
		initial: 50000,
		confirmed: "2025-12",
		closed: false,
		status: { missing, planned: 50000, held: 50000, monthly: 0 },
	};
}
const input = { fixed: 0, income: 310000, living: 300000, inflation: 0, growth: 0 };
const funds = {
	month: "2025-12",
	version: 1,
	monthly: "0",
	deposits: [],
	goals: [goal("2026-12", 20000), goal("2026-01", 10000), goal("2026-01", 20000)],
};
it("groups deadlines and exposes a shortfall even when the year ends positive", () => {
	expect(timeline(funds.goals)[0]).toMatchObject({ year: "2026", total: 200000n });
	const plan = project(funds, input);
	expect(plan.first).toBe("2026-01");
	expect(plan.years[1]).toMatchObject({ end: 70000, minimum: -20000, need: 50000 });
});
it("does not add earmarks as income or treat past deadlines as future months", () => {
	expect(project({ ...funds, goals: [goal("2025-01", 1500)] }, input).years[0]?.end).toBe(-1500);
	expect(project({ ...funds, goals: [goal("2026-01", 10000)] }, input).first).toBe("");
	expect(() =>
		project({ ...funds, goals: [{ ...goal("2026-01", 1), status: null }] }, input),
	).toThrow();
});
it("models compounding only on future surplus and inflation on living costs", () => {
	const base = project(funds, input).years[1]?.end ?? 0;
	expect(project(funds, { ...input, growth: 5 }).years[1]?.end).toBeGreaterThan(base);
	expect(project(funds, { ...input, inflation: 5 }).years[1]?.end).toBeLessThan(base);
	expect(() => project(funds, { ...input, inflation: 100 })).toThrow();
	expect(() => project({ ...funds, goals: [goal("2226-01", 100)] }, input)).toThrow();
});
it("rounds the first annual increase and keeps repayments fixed", () => {
	const scenario = { ...funds, goals: [goal("2027-01", 246366)] };
	const settings = { income: 220000, living: 200050, inflation: 1, growth: 0, fixed: 0 };
	expect(project(scenario, settings).years.at(-1)?.end).toBe(-1);
	expect(project(scenario, { ...settings, living: 0, fixed: 200050 }).first).toBe("");
});
it("rounds exact half-yen costs at 1.5 percent without floating point drift", () => {
	const scenario = { ...funds, goals: [goal("2027-01", 239236)] };
	expect(
		project(scenario, { ...input, living: 200100, income: 220000, inflation: 1.5 }).years.at(-1)
			?.end,
	).toBe(-1);
});
