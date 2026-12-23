import assert from "node:assert/strict";
import test from "node:test";
import { selectSources } from "./context.mjs";
import { EDIT_MODEL, REVIEW_MODEL, rates, usageRow } from "./gateway.mjs";
test("counts cached input once, OpenAI reasoning within output and Gemini thoughts separately", () => {
	const edit = usageRow(
		EDIT_MODEL,
		"repair",
		{
			usage: {
				input_tokens: 1000,
				input_tokens_details: { cached_tokens: 500 },
				output_tokens: 100,
				output_tokens_details: { reasoning_tokens: 50 },
			},
		},
		rates(EDIT_MODEL),
	);
	assert.equal(edit.estimatedUsd, 0.0082);
	const result = {
		usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 80, thoughtsTokenCount: 20 },
	};
	const before = usageRow(
		REVIEW_MODEL,
		"review",
		result,
		rates(REVIEW_MODEL, Date.UTC(2026, 11, 31)),
	);
	assert.equal(before.output, 100);
	assert.equal(before.estimatedUsd, 0.001125);
	assert.equal(
		usageRow(REVIEW_MODEL, "review", result, rates(REVIEW_MODEL, Date.UTC(2027, 0, 1)))
			.estimatedUsd,
		0.00225,
	);
	assert.equal(usageRow(EDIT_MODEL, "generate", {}, rates(EDIT_MODEL)).estimatedUsd, null);
});
test("selection records only counters even if model output is rejected", async () => {
	const usage = [];
	const config = {
		accountId: "a".repeat(32),
		gatewayId: "ai-family-assistant-improvements",
		token: "private",
		specification: "private",
		recordUsage: (r) => usage.push(r),
	};
	await assert.rejects(
		selectSources(config, ["src/core/example.ts"], async (url) => {
			assert.match(url, /improvements\/google-ai-studio.*gemini-3\.8-flash/);
			return Response.json({
				usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 5 },
				candidates: [{ finishReason: "MAX_TOKENS" }],
			});
		}),
		/token limit/,
	);
	assert.equal(usage[0].phase, "select");
	assert.equal(usage[0].input, 20);
	assert.ok(!JSON.stringify(usage).includes("private"));
});
