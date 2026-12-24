import { type Step, type Workflow, workflow } from "../../domain/jobs/workflow";
import type { TextGenerator } from "../ports/text-generator";
import { workflowPrompt } from "../prompts/workflow";

interface Tools {
	prior?: string | undefined;
	read(step: Exclude<Step, { kind: "ask" } | { kind: "wait" }>): Promise<unknown>;
	checkpoint(state: Workflow): Promise<boolean>;
	generate: TextGenerator;
	now(): number;
}
export async function runWorkflow(goal: string, raw: string, tools: Tools) {
	const state = workflow(raw);
	while (state.results.length < state.steps.length) {
		const index = state.results.length;
		const step = state.steps[index];
		if (!step) throw Error("Invalid plan");
		if (step.kind === "ask") return { kind: "ask" as const, step, index };
		if (step.kind === "wait" && Date.parse(step.at) > tools.now())
			return { kind: "wait" as const, until: Date.parse(step.at) };
		const result =
			step.kind === "wait" ? step.at : JSON.stringify(await tools.read(step)).slice(0, 3000);
		state.results.push(result);
		if (!(await tools.checkpoint(state))) return { kind: "stale" as const };
	}
	const summary = await tools.generate.generate({
		system: workflowPrompt,
		messages: [
			{
				role: "user",
				content: JSON.stringify({
					goal,
					prior: tools.prior,
					steps: state.steps,
					results: state.results,
					now: new Date(tools.now()).toISOString(),
				}),
			},
		],
	});
	if (!summary.trim()) throw Error("Empty report");
	return { kind: "report" as const, summary: summary.slice(0, 1600), notify: true };
}
