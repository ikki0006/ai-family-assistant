import { completeReport, documentLimit, editDocument } from "../../domain/jobs/document-edit";
import {
	type DecisionStep,
	type Step,
	type Workflow,
	conditionalReads,
	workflow,
} from "../../domain/jobs/workflow";
import { IncompleteGenerationError, type TextGenerator } from "../ports/text-generator";
import { decisionPrompt, editPrompt, workflowPrompt } from "../prompts/workflow";

interface Tools {
	prior?: string | undefined;
	read(step: Exclude<Step, DecisionStep | { kind: "ask" } | { kind: "wait" }>): Promise<unknown>;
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
export function stepResult(value: unknown, limit = 3000) {
	const full = JSON.stringify(value);
	if (full.length <= limit) return full;
	const rows = Array.isArray(value) ? value : [value];
	const included: unknown[] = [];
	for (const row of rows) {
		if (JSON.stringify([...included, row]).length > limit - 60) continue;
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
		const result = await executeStep(step, goal, state, tools);
		state.results.push(result);
		if (!(await tools.checkpoint(state))) return { kind: "stale" as const };
	}
	return generateReport(goal, state, tools);
}
async function executeStep(
	step: Exclude<Step, { kind: "ask" }>,
	goal: string,
	state: Workflow,
	tools: Tools,
) {
	if (step.kind === "wait") return step.at;
	if (step.kind !== "decide") return stepResult(await tools.read(step));
	const response = await tools.generate.generate({
		system: decisionPrompt,
		messages: [
			{
				role: "user",
				content: JSON.stringify({
					goal,
					step,
					previous: state.steps.slice(0, state.results.length),
					results: state.results,
				}),
			},
		],
	});
	const choice = selectedRead(step, response);
	if (!choice) return JSON.stringify({ choice: "skip" });
	const result = await tools.read({ kind: choice });
	return JSON.stringify({ choice, result: JSON.parse(stepResult(result, 2940)) });
}
function selectedRead(step: DecisionStep, response: string) {
	if (response.length > 128) return;
	let value: unknown;
	try {
		value = JSON.parse(response);
	} catch {
		return;
	}
	if (
		!value ||
		typeof value !== "object" ||
		!("choice" in value) ||
		Object.keys(value).length !== 1
	)
		return;
	return conditionalReads.find((name) => name === value.choice && step.options.includes(name));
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
