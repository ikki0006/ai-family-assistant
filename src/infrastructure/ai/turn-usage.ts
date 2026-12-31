import { z } from "zod";

export const DECISION_MODEL = "gemini-decision-2";
export const GEMINI_MODEL = "gemini-helium";
// Bump the revision when the evaluation criteria, inference settings or prices change.
export const reviewCriteria = `once-v5/${DECISION_MODEL}/${GEMINI_MODEL}`;

// Version of the monthly lookup and its follow-up evidence, independent of reminders.
export const analysisCriteria = `asset-followup-v2/${DECISION_MODEL}/${GEMINI_MODEL}`;

const tokens = z.number().int().min(0).max(100_000_000);
const usage = z.object({
	promptTokenCount: tokens,
	candidatesTokenCount: tokens.optional(),
	thoughtsTokenCount: tokens.default(0),
	cachedContentTokenCount: tokens.default(0),
});

// Integer nano-USD. Keep prices aligned with the shared Gateway and live evaluation.
export function estimatedCost(model: string, metadata: unknown) {
	const parsed = usage.safeParse(metadata);
	if (!parsed.success) return;
	const {
		promptTokenCount: input,
		candidatesTokenCount: output,
		thoughtsTokenCount: thought,
		cachedContentTokenCount: cached,
	} = parsed.data;
	if (cached > input) return;
	if (model === "gemini-decision-2") return input * 100;
	if (model !== "gemini-helium" || output === undefined) return;
	return (input - cached) * 1500 + cached * 75 + (output + thought) * 7500;
}

export class TurnUsage {
	constructor(readonly retryUntil = 0) {}
	retries = 0;
	recovered = 0;
	calls = 0;
	priced = 0;
	nanoUsd = 0;
	record(model: string, metadata: unknown) {
		const cost = estimatedCost(model, metadata);
		if (cost === undefined) return;
		this.priced++;
		this.nanoUsd += cost;
	}
}
