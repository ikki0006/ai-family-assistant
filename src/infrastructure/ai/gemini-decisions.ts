import { z } from "zod";
import type {
	DecisionEngine,
	DecisionRequest,
	TopicSelector,
} from "../../application/ports/decision-engine";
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
const resultSchema = (directed: typeof binary | typeof continuation) =>
	z.object({
		answers: z.object({
			directed_to_bot: directed,
			should_participate: binary,
			schedule_read: binary,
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

const results = { noul: resultSchema(binary), choice: resultSchema(continuation) };
export function createDecisionEngine(
	ai: Pick<Ai, "gateway">,
	gatewayId: string,
	log?: Diagnostics,
): DecisionEngine & { topics: TopicSelector } {
	if (!gatewayId.trim()) throw new Error("Missing AI Gateway configuration");
	async function query(request: DecisionRequest | Parameters<TopicSelector["decide"]>[0]) {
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
			return raw;
		} catch (error) {
			if (signal.aborted) log?.failure("llm_timeout");
			if (error instanceof z.ZodError || error instanceof SyntaxError)
				log?.failure("llm_invalid_response");
			if (error instanceof AiUsageLimitError) throw error;
			throw new Error("Conversation routing unavailable");
		}
	}
	return {
		async decide(request) {
			const raw = await query(request);
			const parsed = results[request.questions.directed_to_bot.type].safeParse(raw);
			if (!parsed.success) {
				log?.failure("llm_invalid_response");
				throw Error("Conversation routing unavailable");
			}
			return parsed.data.answers;
		},
		topics: {
			async decide(request) {
				const raw = await query(request);
				return z
					.object({
						answers: z.object({
							thread: z.object({ choice: z.string(), confidence: probability }),
						}),
					})
					.parse(raw).answers;
			},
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
