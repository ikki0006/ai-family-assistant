import { z } from "zod";
const field = z
	.string()
	.trim()
	.min(1)
	.max(140)
	.regex(/^[^\p{Cc}\p{Cf}]+$/u);
export const researchPlan = z.strictObject({
	goal: field,
	query: field,
	extraQuery: field.optional(),
	at: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\+09:00$/),
	days: z.number().int().min(1).max(30),
});
