import { z } from "zod";
import type { DecisionEngine } from "../../application/ports/decision-engine";
import type { Diagnostics } from "../../application/ports/diagnostics";
import { AiUsageLimitError } from "../../application/ports/text-generator";

const probability = z.number().min(0).max(1);
const binary = z.object({ noul: probability, confidence: probability });
const result = z.object({
	answers: z.object({
		directed_to_bot: binary,
		should_participate: binary,
		schedule_read: binary,
		should_propose_job: binary.optional(),
		needs_history: binary.optional(),
		thread: z.object({ choice: z.string(), confidence: probability }),
	}),
});

export function createDecisionEngine(
	ai: Pick<Ai, "gateway">,
	gatewayId: string,
	log?: Diagnostics,
): DecisionEngine {
	if (!gatewayId.trim()) throw new Error("Missing AI Gateway configuration");
	return {
		async decide(request) {
			const signal = AbortSignal.timeout(5000);
			try {
				const response = await ai.gateway(gatewayId).run(
					{
						provider: "google-ai-studio",
						endpoint: "v1beta/decisions",
						headers: { "Content-Type": "application/json", "cf-aig-byok-alias": "default" },
						query: { model: "gemini-decision-2", ...request },
					},
					{
						signal,
						extraHeaders: {
							"cf-aig-custom-cost": JSON.stringify({ per_token_in: 0.0000001, per_token_out: 0 }),
						},
						gateway: { id: gatewayId, skipCache: true, collectLog: false, requestTimeoutMs: 5000 },
					},
				);
				checkResponse(response, log);
				return result.parse(await response.json()).answers;
			} catch (error) {
				if (signal.aborted) log?.failure("llm_timeout");
				if (error instanceof z.ZodError || error instanceof SyntaxError)
					log?.failure("llm_invalid_response");
				if (error instanceof AiUsageLimitError) throw error;
				throw new Error("Conversation routing unavailable");
			}
		},
	};
}

function checkResponse(response: Response, log?: Diagnostics) {
	if (response.ok) return;
	if ([402, 429].includes(response.status)) {
		log?.failure("llm_rate_or_budget_limited", response.status);
		throw new AiUsageLimitError();
	}
	log?.failure("llm_api_failed", response.status);
	throw new Error("Decision rejected");
}
