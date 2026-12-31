import { expect, it } from "vitest";
import { baseline, compareFollowups, probes } from "../evals/secretary-probes";
it("compares fixed follow-up positions without counting failures and early stops as improvements", () => {
	const observed = Object.values(baseline).join("");
	expect(observed).toHaveLength(18);
	expect(observed.split("+").length - 1).toBe(8);
	expect(Object.values(probes).reduce((sum, v) => sum + v.length - 1, 0)).toBe(21);
	const a = [[], ["route:observe"], ["route:read"]];
	const b = [[], ["route:respond"], ["route:observe"]];
	expect(compareFollowups("SK01", a, b).map((v) => v.delta)).toEqual(["improved", "regressed"]);
	expect(
		compareFollowups("SK01", a, [[], ["route:unavailable", "reply"]]).map((v) => v.delta),
	).toEqual(["unknown", "unknown"]);
});
