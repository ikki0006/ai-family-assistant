import { completeReport, documentLimit, editDocument } from "../../domain/jobs/document-edit";
import { type Step, type Workflow, workflow } from "../../domain/jobs/workflow";
import { IncompleteGenerationError, type TextGenerator } from "../ports/text-generator";
import { editPrompt, workflowPrompt } from "../prompts/workflow";

interface Tools {
	prior?: string | undefined;
	read(step: Exclude<Step, { kind: "ask" } | { kind: "wait" }>): Promise<unknown>;
	checkpoint(state: Workflow): Promise<boolean>;
	generate: TextGenerator;
	now(): number;
}
export async function runWorkflow(goal: string, raw: string, tools: Tools) {
	const state = workflow(raw);
	if (state.update && tools.prior === undefined) throw Error("Missing parent");
	if (tools.prior && tools.prior.length > documentLimit)
		return { kind: "notice" as const, reason: "limit" as const };
	return advance(goal, state, tools);
}
// Preserve complete rows and make omissions explicit to the report generator.
export function stepResult(value: unknown) {
	const full = JSON.stringify(value);
	if (full.length <= 3000) return full;
	const rows = Array.isArray(value) ? value : [value];
	const included: unknown[] = [];
	for (const row of rows) {
		if (JSON.stringify([...included, row]).length > 2940) continue;
		included.push(row);
	}
	return JSON.stringify({ rows: included, omitted: rows.length - included.length });
}
async function advance(goal: string, state: Workflow, tools: Tools) {
	while (state.results.length < state.steps.length) {
		const index = state.results.length;
		const step = state.steps[index];
		if (!step) throw Error("Invalid plan");
		if (step.kind === "ask") return { kind: "ask" as const, step, index };
		if (step.kind === "wait" && Date.parse(step.at) > tools.now())
			return { kind: "wait" as const, until: Date.parse(step.at) };
		const result = step.kind === "wait" ? step.at : stepResult(await tools.read(step));
		state.results.push(result);
		if (!(await tools.checkpoint(state))) return { kind: "stale" as const };
	}
	return generateReport(goal, state, tools);
}
async function generateReport(goal: string, state: Workflow, tools: Tools) {
	const summary = await tools.generate
		.generate({
			system: tools.prior === undefined ? workflowPrompt : editPrompt,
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
		})
		.catch((error: unknown) => {
			if (error instanceof IncompleteGenerationError) return;
			throw error;
		});
	if (summary === undefined) return { kind: "notice" as const, reason: "limit" as const };
	return tools.prior === undefined ? completeReport(summary) : editDocument(tools.prior, summary);
}
