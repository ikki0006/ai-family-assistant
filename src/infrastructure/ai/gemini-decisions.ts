import { z } from "zod";
import type { DecisionEngine, DecisionRequest } from "../../application/ports/decision-engine";
import type { Diagnostics } from "../../application/ports/diagnostics";
import { AiUsageLimitError } from "../../application/ports/text-generator";
import { infer } from "./inference-retry";

import { DECISION_MODEL } from "./turn-usage";

const probability = z.number().min(0).max(1);
const binary = z.object({ noul: probability, confidence: probability });
const continuation = z
	.object({
		choice: z.enum(["assistant", "family", "unclear"]),
		confidence: probability,
	})
	.transform(({ choice, confidence }) => ({
		choice,
		noul: choice === "assistant" ? confidence : 0,
		confidence,
	}));
// Unasked questions confer no authority. Missing requested answers still fail.
const inactive = { noul: 0, confidence: 0 };
const omitted = z
	.unknown()
	.optional()
	.transform(() => inactive);
const resultSchema = (questions: DecisionRequest["questions"]) =>
	z.object({
		answers: z.object({
			directed_to_bot:
				questions.directed_to_bot?.type === "choice"
					? continuation
					: questions.directed_to_bot
						? binary
						: omitted,
			should_participate: questions.should_participate ? binary : omitted,
			schedule_read: questions.schedule_read ? binary : omitted,
			should_propose_job: binary.optional(),
			improvement_request: binary.optional(),
			needs_history: binary.optional(),
			reply_quality: z
				.object({
					choice: z.enum(["context", "initiative", "topic", "none"]),
					confidence: probability,
				})
				.optional()
				.catch(undefined),
			relation: z.object({ choice: z.string(), confidence: probability }).optional(),
			external: z
				.object({ choice: z.string(), confidence: probability })
				.optional()
				.catch(undefined),
			evidence: z
				.object({ choice: z.string(), confidence: probability })
				.optional()
				.catch(undefined),
			intent: z.object({ choice: z.string(), confidence: probability }).optional(),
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
				const response = await infer(log?.usage, signal, Date.now() + 5000, () =>
					ai.gateway(gatewayId).run(
						{
							provider: "google-ai-studio",
							endpoint: "v1beta/decisions",
							headers: { "Content-Type": "application/json", "cf-aig-byok-alias": "default" },
							query: { model: DECISION_MODEL, ...request },
						},
						{
							signal,
							extraHeaders: {
								"cf-aig-custom-cost": JSON.stringify({ per_token_in: 0.0000001, per_token_out: 0 }),
							},
							gateway: {
								id: gatewayId,
								skipCache: true,
								collectLog: false,
								requestTimeoutMs: 5000,
							},
						},
					),
				);
				checkResponse(response, log);
				const raw = await response.json<{ usageMetadata?: unknown }>();
				log?.usage?.record(DECISION_MODEL, raw?.usageMetadata);
				return resultSchema(request.questions).parse(raw).answers;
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
	if (response.status === 402 || response.status === 429) {
		log?.failure("llm_rate_or_budget_limited", response.status);
		throw new AiUsageLimitError(response.status);
	}
	log?.failure("llm_api_failed", response.status);
	throw new Error("Decision rejected");
}
