import { expect, it } from "vitest";
import { stepResult } from "../../src/application/jobs/run-workflow";
it("only saves complete rows and reports omissions when the workflow context fills up", () => {
	const row = { text: "あ".repeat(1800) };
	const result = stepResult([row, row]);
	expect(JSON.parse(result)).toEqual({ rows: [row], omitted: 1 });
	expect(result.length).toBeLessThanOrEqual(3000);
});
it("retains later rows if the first result alone would overflow", () => {
	expect(JSON.parse(stepResult(["x".repeat(4000), "短い結果"]))).toEqual({
		rows: ["短い結果"],
		omitted: 1,
	});
});
