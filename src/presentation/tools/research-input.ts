import { z } from "zod";
import { conditionalReads } from "../../domain/jobs/workflow";
const field = z
	.string()
	.trim()
	.min(1)
	.max(140)
	// JSON Schema has no JS regex flags. Keep Unicode property checks in the Worker.
	.refine((value) => !/[\p{Cc}\p{Cf}]/u.test(value));
export const researchPlan = z.strictObject({
	goal: field,
	query: field,
	extraQuery: field.optional(),
	at: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\+09:00$/),
	days: z.number().int().min(1).max(30),
});

const step = z.discriminatedUnion("kind", [
	z.strictObject({
		kind: z.literal("decide"),
		purpose: field,
		options: z.array(z.enum(conditionalReads)).min(1).max(3),
	}),
	z.strictObject({
		kind: z.literal("ask"),
		question: field,
		choices: z.array(field.max(18)).min(2).max(4),
	}),
	z.strictObject({ kind: z.literal("search"), query: field }),
	z.strictObject({ kind: z.literal("wait"), at: researchPlan.shape.at }),
	z.strictObject({ kind: z.enum(["tasks", "reminders", "lists", "related"]) }),
]);
export const documentTarget = {
	space: field.max(40).optional(),
	update: z.strictObject({ key: z.uuid(), version: z.number().int().positive() }).optional(),
};
export const workflowInput = z.strictObject({
	goal: field,
	verify: z
		.strictObject({ condition: field, options: z.array(z.enum(conditionalReads)).max(3) })
		.optional(),
	steps: z.array(step).min(1).max(6),
});
export function workflowPlan(input: unknown) {
	const { goal, steps, verify } = workflowInput.parse(input);
	return { goal, steps, ...(verify ? { verify } : {}), query: "", days: 1, at: "now" };
}
