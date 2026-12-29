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
		current: () => true,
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

const verify = { condition: "候補ごとに準備物を示す", options: ["tasks", "lists", "reminders"] };
const verified = workflowPlan({ goal: plan.goal, steps: [ask], verify });
const approved = JSON.stringify({ ...verified, results: ["比較"] });
it("discloses all fallback sources and rejects mixed or excessive plans", () => {
	expect(validPlan(verified, 0)).toBe(true);
	expect(describePlan(verified)).toContain("準備物を示す");
	expect(describePlan(verified)).toContain("家族のタスク・共有リスト・家族の通知予定");
	for (const steps of [
		[ask, decide],
		[ask, { kind: "tasks" }],
		[ask, ask, ask, ask],
	])
		expect(validPlan(workflowPlan({ goal: plan.goal, steps, verify }), 0)).toBe(false);
});
it("checks drafts and checkpoints a bounded plan before each supplemental read", async () => {
	const tools = runtime("案");
	const saved: string[] = [];
	tools.checkpoint.mockImplementation(async (state) => {
		saved.push(JSON.stringify(state));
		return true;
	});
	for (const choice of ["tasks", "lists", "reminders"])
		tools.generate.generate
			.mockResolvedValueOnce(JSON.stringify({ choice }))
			.mockResolvedValueOnce("更新案");
	tools.generate.generate.mockResolvedValueOnce('{"choice":"complete"}');
	expect(await runWorkflow(plan.goal, approved, tools)).toMatchObject({
		kind: "report",
		summary: "更新案",
	});
	expect(tools.read).toHaveBeenCalledTimes(3);
	expect(saved).toHaveLength(6);
	expect(JSON.parse(saved[4] ?? "")).toMatchObject({ replans: 3, results: expect.any(Array) });
	const retry = runtime("最終案");
	retry.generate.generate.mockResolvedValueOnce('{"choice":"complete"}');
	await runWorkflow(plan.goal, saved[5] ?? "", retry);
	expect(retry.read).not.toHaveBeenCalled();
	const exhausted = runtime("未確認");
	exhausted.generate.generate.mockResolvedValueOnce('{"choice":"stop"}');
	expect(await runWorkflow(plan.goal, saved[5] ?? "", exhausted)).toEqual({
		kind: "notice",
		reason: "exhausted",
	});
	expect(exhausted.read).not.toHaveBeenCalled();
});
it.each([
	["bad", "malformed"],
	['{"choice":"search"}', "disallowed"],
	['{"choice":"complete","query":"x"}', "malformed"],
	['{"choice":null}', "malformed"],
	['{"choice":"stop"}', "insufficient"],
])("stops without publishing for %s", async (answer, reason) => {
	const tools = runtime("案");
	tools.generate.generate.mockResolvedValueOnce(answer);
	expect(await runWorkflow(plan.goal, approved, tools)).toEqual({
		kind: "notice",
		reason,
	});
	expect(tools.read).not.toHaveBeenCalled();
});
it("stops a new read after cancellation and rejects repeated sources", async () => {
	const tools = runtime("案");
	tools.generate.generate.mockResolvedValue('{"choice":"tasks"}');
	tools.checkpoint.mockResolvedValueOnce(false);
	expect(await runWorkflow(plan.goal, approved, tools)).toEqual({ kind: "stale" });
	expect(tools.read).not.toHaveBeenCalled();
	expect(await runWorkflow(plan.goal, approved, tools)).toMatchObject({ reason: "disallowed" });
	expect(tools.read).toHaveBeenCalledOnce();
});
it("does not send the draft for review after cancellation", async () => {
	const tools = runtime("案");
	tools.current = () => false;
	expect(await runWorkflow(plan.goal, approved, tools)).toEqual({ kind: "stale" });
	expect(tools.generate.generate).toHaveBeenCalledOnce();
});
