import { afterEach, describe, expect, it, vi } from "vitest";
import { createGeminiTextGenerator } from "../../src/infrastructure/ai/gemini-text-generator";
import { diagnostics } from "../../src/infrastructure/observability/diagnostics";
import { modelText } from "../integration/gemini-fixtures";

afterEach(() => vi.restoreAllMocks());

function generator(run: ReturnType<typeof vi.fn>) {
	return createGeminiTextGenerator(
		{ gateway: () => ({ run }) } as unknown as Ai,
		"family",
		diagnostics,
	);
}
const input = { system: "test", messages: [{ role: "user" as const, content: "private prompt" }] };

// Cover the old direct-provider contract as a negative regression case.
describe("guards against reverting to a client that", () => {
	it("uses the actual OpenAI SDK with Sakana's URL and standard fugu only", async () => {
		const direct = vi.spyOn(globalThis, "fetch").mockRejectedValue(Error("Unexpected direct call"));
		const run = vi.fn().mockImplementation(async () => modelText("こんにちは"));
		const model = generator(run);
		for (const content of ["最初の質問", "次の質問"]) {
			expect(await model.generate({ system: "test", messages: [{ role: "user", content }] })).toBe(
				"こんにちは",
			);
		}
		expect(direct).not.toHaveBeenCalled();
		expect(run).toHaveBeenCalledTimes(2);
		for (const [request, options] of run.mock.calls) {
			expect(options.gateway.id).toBe("family");
			expect(request.provider).toBe("google-ai-studio");
			expect(request.endpoint).toBe("v1beta/models/gemini-helium:generateContent");
			expect(request.headers).not.toHaveProperty("authorization");
			expect(request.query).not.toHaveProperty("previous_response_id");
			expect(request.query).not.toHaveProperty("tools");
			expect(request.query).toHaveProperty("generationConfig.maxOutputTokens", 2048);
		}
		expect(run).toHaveBeenLastCalledWith(
			expect.objectContaining({
				query: expect.objectContaining({
					contents: [{ role: "user", parts: [{ text: "次の質問" }] }],
				}),
			}),
			expect.anything(),
		);
	});
});

it.each([401, 403, 429, 500])("does not retry or leak provider errors (%i)", async (status) => {
	const output = vi.spyOn(console, "error").mockImplementation(() => {});
	const run = vi
		.fn()
		.mockResolvedValue(new Response("private provider response and credential", { status }));
	await expect(generator(run).generate(input)).rejects.toThrow(
		status === 429 ? "AI usage limit reached" : "Gemini generation failed",
	);
	expect(run).toHaveBeenCalledOnce();
	expect(output.mock.calls[0]).toEqual([
		JSON.stringify({
			event: status === 429 ? "llm_rate_or_budget_limited" : "llm_api_failed",
			upstreamStatus: status,
		}),
	]);
	expect(JSON.stringify(output.mock.calls)).not.toContain("private");
});
it("rejects empty responses without logging their content", async () => {
	const output = vi.spyOn(console, "error").mockImplementation(() => {});
	await expect(
		generator(vi.fn().mockResolvedValue(modelText(" "))).generate(input),
	).rejects.toThrow("Gemini generation failed");
	expect(output.mock.calls).toEqual([[JSON.stringify({ event: "llm_empty_response" })]]);
});
it("classifies connection failures without leaking private exceptions", async () => {
	const output = vi.spyOn(console, "error").mockImplementation(() => {});
	const run = vi.fn().mockRejectedValue(new Error("private transport details"));
	await expect(generator(run).generate(input)).rejects.toThrow("Gemini generation failed");
	expect(run).toHaveBeenCalledOnce();
	expect(output.mock.calls).toEqual([[JSON.stringify({ event: "llm_generation_failed" })]]);
});
it("cancels a slow generation at the configured deadline without retrying", async () => {
	const output = vi.spyOn(console, "error").mockImplementation(() => {});
	const controller = new AbortController();
	const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(controller.signal);
	const run = vi.fn().mockImplementation(
		async (_request, { signal }) =>
			new Promise((_, reject) => {
				signal.addEventListener("abort", () => reject(Error("private timeout")), { once: true });
			}),
	);
	const rejection = expect(generator(run).generate(input)).rejects.toThrow(
		"Gemini generation failed",
	);
	await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
	controller.abort();
	await rejection;
	expect(timeout).toHaveBeenCalledWith(120_000);
	expect(run).toHaveBeenCalledOnce();
	expect(output.mock.calls).toEqual([[JSON.stringify({ event: "llm_timeout" })]]);
});
