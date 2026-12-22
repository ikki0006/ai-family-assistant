import { z } from "zod";
import type { DecisionEngine } from "../../application/ports/decision-engine";
import { AiUsageLimitError } from "../../application/ports/text-generator";

const probability = z.number().min(0).max(1);
const binary = z.object({ noul: probability, confidence: probability });
const result = z.object({
	answers: z.object({
		directed_to_bot: binary,
		should_participate: binary,
		schedule_read: binary,
		thread: z.object({ choice: z.string(), confidence: probability }),
	}),
});

export function createDecisionEngine(ai: Pick<Ai, "gateway">, gatewayId: string): DecisionEngine {
	if (!gatewayId.trim()) throw new Error("Missing AI Gateway configuration");
	return {
		async decide(request) {
			try {
				const response = await ai.gateway(gatewayId).run(
					{
						provider: "google-ai-studio",
						endpoint: "v1beta/decisions",
						headers: { "Content-Type": "application/json", "cf-aig-byok-alias": "default" },
						query: { model: "gemini-decision-2", ...request },
					},
					{
						signal: AbortSignal.timeout(5000),
						extraHeaders: {
							"cf-aig-custom-cost": JSON.stringify({ per_token_in: 0.0000001, per_token_out: 0 }),
						},
						gateway: { id: gatewayId, skipCache: true, collectLog: false, requestTimeoutMs: 5000 },
					},
				);
				if ([402, 429].includes(response.status)) throw new AiUsageLimitError();
				if (!response.ok) throw new Error();
				return result.parse(await response.json()).answers;
			} catch (error) {
				if (error instanceof AiUsageLimitError) throw error;
				throw new Error("Conversation routing unavailable");
			}
		},
	};
}
