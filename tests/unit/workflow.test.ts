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

import { vi } from "vitest";
import { runWorkflow } from "../../src/application/jobs/run-workflow";
import { describePlan, validPlan } from "../../src/domain/jobs/research";
import { workflowPlan } from "../../src/presentation/tools/research-input";

const ask = { kind: "ask", question: "どうする？", choices: ["比較", "見送る"] };
const decide = { kind: "decide", purpose: "候補を探す", options: ["tasks", "lists"] };
const plan = workflowPlan({ goal: "架空の計画", steps: [ask, decide] });
const raw = JSON.stringify({ steps: plan.steps, results: ["比較"] });
function runtime(choice: string) {
	return {
		now: () => 0,
		read: vi.fn().mockResolvedValue(["候補"]),
		checkpoint: vi.fn().mockResolvedValue(true),
		generate: { generate: vi.fn().mockResolvedValueOnce(choice).mockResolvedValue("報告") },
	};
}
it("shows conditional sources for approval and limits the plan to a single decision after a result", () => {
	expect(validPlan(plan, 0)).toBe(true);
	expect(describePlan(plan)).toContain("家族のタスク・共有リスト");
	for (const steps of [[decide], [ask, decide, decide]])
		expect(validPlan(workflowPlan({ goal: plan.goal, steps }), 0)).toBe(false);
	expect(() =>
		workflowPlan({ goal: plan.goal, steps: [ask, { ...decide, options: ["search"] }] }),
	).toThrow();
});
it("chooses only one approved read and resumes after the completed step without repeating it", async () => {
	const tools = runtime('{"choice":"lists"}');
	expect(await runWorkflow(plan.goal, raw, tools)).toMatchObject({ kind: "report" });
	expect(tools.generate.generate.mock.calls[0]?.[0].messages[0].content).toContain("比較");
	expect(tools.read).toHaveBeenCalledExactlyOnceWith({ kind: "lists" });
	const state = tools.checkpoint.mock.calls[0]?.[0];
	expect(JSON.parse(state.results[1])).toEqual({ choice: "lists", result: ["候補"] });
	await runWorkflow(plan.goal, JSON.stringify(state), tools);
	expect(tools.read).toHaveBeenCalledOnce();
	expect(tools.generate.generate).toHaveBeenCalledTimes(3);
});
it.each([
	'{"choice":"skip"}',
	'{"choice":"reminders"}',
	'{"choice":"search"}',
	'{"choice":"tasks","extra":true}',
	"unknown",
])("makes no read for %s", async (choice) => {
	const tools = runtime(choice);
	await runWorkflow(plan.goal, raw, tools);
	expect(tools.read).not.toHaveBeenCalled();
	expect(JSON.parse(tools.checkpoint.mock.calls[0]?.[0].results[1])).toEqual({ choice: "skip" });
});
it("does not generate a report if the job was cancelled during a decision", async () => {
	const tools = runtime('{"choice":"tasks"}');
	tools.checkpoint.mockResolvedValue(false);
	expect(await runWorkflow(plan.goal, raw, tools)).toEqual({ kind: "stale" });
	expect(tools.generate.generate).toHaveBeenCalledOnce();
});
it("leaves an interrupted decision for the existing retry policy", async () => {
	const tools = runtime("unused");
	tools.generate.generate.mockReset().mockRejectedValue(Error("timeout"));
	await expect(runWorkflow(plan.goal, raw, tools)).rejects.toThrow("timeout");
	expect(tools.read).not.toHaveBeenCalled();
	expect(tools.checkpoint).not.toHaveBeenCalled();
});
