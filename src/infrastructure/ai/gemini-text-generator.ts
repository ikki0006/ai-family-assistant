import { z } from "zod";
import type { GenerationInput } from "../../application/conversation/conversation";
import type { Diagnostics } from "../../application/ports/diagnostics";
import type { AgentResult, CommandTool, ReadTool } from "../../application/ports/read-tools";
import type { TextGenerator } from "../../application/ports/text-generator";
import { AiUsageLimitError } from "../../application/ports/text-generator";

export const GEMINI_MODEL = "gemini-helium";

const completion = z.object({
	candidates: z
		.array(
			z.object({
				finishReason: z.literal("STOP"),
				content: z.object({
					parts: z.array(
						z.object({ text: z.string().optional(), thought: z.boolean().optional() }),
					),
				}),
			}),
		)
		.min(1),
});

// All calls, including future summarization, must use this gateway path.
export function createGeminiTextGenerator(
	ai: Pick<Ai, "gateway">,
	gatewayId: string,
	diagnostics?: Diagnostics,
	timeoutMs = 120_000,
	tools: ReadTool[] = [],
): TextGenerator {
	const agent = createGeminiToolAgent(ai, gatewayId, diagnostics, timeoutMs);
	return {
		async generate(input) {
			const result = await agent(input, tools, []);
			if ("text" in result) return result.text;
			throw new Error("Unexpected tool");
		},
	};
}
export function createGeminiToolAgent(
	ai: Pick<Ai, "gateway">,
	gatewayId: string,
	diagnostics: Diagnostics | undefined,
	timeoutMs: number,
) {
	if (!gatewayId.trim()) throw new Error("Missing AI Gateway configuration");
	return async (
		input: GenerationInput,
		tools: ReadTool[],
		commands: CommandTool[],
	): Promise<AgentResult> => {
		const signal = AbortSignal.timeout(timeoutMs);
		try {
			const history = input.messages.map((message) => ({
				role: message.role === "assistant" ? "model" : "user",
				parts: [
					{ text: message.content },
					...(message.image
						? [
								{
									inlineData: {
										mimeType: message.image.mimeType,
										data: message.image.data,
									},
								},
							]
						: []),
				],
			}));
			const request = (turns: unknown[], declarations: CommandTool[]) =>
				ai.gateway(gatewayId).run(
					{
						provider: "google-ai-studio",
						endpoint: `v1beta/models/${GEMINI_MODEL}:generateContent`,
						headers: { "Content-Type": "application/json", "cf-aig-byok-alias": "default" },
						query: {
							systemInstruction: { parts: [{ text: input.system }] },
							contents: turns,
							...(declarations.length
								? {
										tools: [
											{
												functionDeclarations: declarations.map(
													({ name, description, parametersJsonSchema }) => ({
														name,
														description,
														...(parametersJsonSchema ? { parametersJsonSchema } : {}),
													}),
												),
											},
										],
									}
								: {}),
							generationConfig: {
								maxOutputTokens: 2048,
								thinkingConfig: { thinkingLevel: "low", includeThoughts: false },
							},
						},
					},
					{
						signal,
						gateway: {
							id: gatewayId,
							skipCache: true,
							collectLog: false,
							requestTimeoutMs: timeoutMs,
						},
					},
				);
			return await runTurns(request, history, tools, commands, diagnostics);
		} catch (error) {
			if (error instanceof AiUsageLimitError) throw error;
			if (error instanceof z.ZodError || error instanceof SyntaxError)
				diagnostics?.failure("llm_invalid_response");
			else diagnostics?.failure(signal.aborted ? "llm_timeout" : "llm_generation_failed");
			// Provider exceptions and response bodies may contain private data.
			throw new Error("Gemini generation failed");
		}
	};
}

async function readResponse(
	response: Response,
	diagnostics: Diagnostics | undefined,
): Promise<unknown> {
	if (!response.ok) {
		diagnostics?.failure(
			[402, 429].includes(response.status) ? "llm_rate_or_budget_limited" : "llm_api_failed",
			response.status,
		);
		if ([402, 429].includes(response.status)) throw new AiUsageLimitError();
		throw new Error("AI request rejected");
	}
	return response.json();
}
function readCompletion(raw: unknown) {
	const answer = completion
		.parse(raw)
		.candidates[0]?.content.parts.filter((part) => !part.thought)
		.map((part) => part.text ?? "")
		.join("")
		.trim();
	if (!answer) throw new Error("Empty AI response");
	return answer;
}

// Preserve the complete model turn (including thought signatures) only in this call.
const calls = z.object({
	candidates: z
		.array(
			z.object({
				finishReason: z.literal("STOP"),
				content: z
					.object({
						parts: z.array(
							z
								.object({
									functionCall: z
										.object({
											name: z.string(),
											args: z.record(z.string(), z.unknown()).optional(),
											id: z.string().optional(),
										})
										.optional(),
								})
								.passthrough(),
						),
					})
					.passthrough(),
			}),
		)
		.length(1),
});
function selectedCommand(raw: unknown, allowed: CommandTool[]) {
	const parts = calls.parse(raw).candidates[0]?.content.parts ?? [];
	const requests = parts.flatMap((p) => (p.functionCall ? [p.functionCall] : []));
	const call = requests[0];
	if (requests.length !== 1 || !call || !allowed.some((t) => t.name === call.name)) return;
	return { call: { name: call.name, args: call.args ?? {} } };
}

async function runTurns(
	request: (history: unknown[], declarations: CommandTool[]) => Promise<Response>,
	history: unknown[],
	tools: ReadTool[],
	commands: CommandTool[],
	diagnostics?: Diagnostics,
): Promise<AgentResult> {
	const initial = commands.filter((t) => !t.afterRead);
	const declarations = [...tools, ...initial];
	const raw = await readResponse(await request(history, declarations), diagnostics);
	if (!declarations.length) return { text: readCompletion(raw) };
	const command = selectedCommand(raw, initial);
	if (command) return command;
	const followup = await readCalls(raw, tools, diagnostics);
	if (!followup) return { text: readCompletion(raw) };
	const historyTools = tools.filter((t) => t.parametersJsonSchema);
	if (historyTools.some((t) => followup.names.includes(t.name)))
		return historyAnswer(request, [...history, ...followup.turns], historyTools, diagnostics);
	const allowed = commands.filter((t) => t.afterRead && followup.names.includes(t.afterRead));
	const final = await readResponse(
		await request([...history, ...followup.turns], allowed),
		diagnostics,
	);
	const selected = selectedCommand(final, allowed);
	if (selected) return selected;
	if (calls.parse(final).candidates[0]?.content.parts.some((part) => part.functionCall))
		throw new Error("Unexpected tool round");
	return { text: readCompletion(final) };
}

// A history lookup may need search → topic → exact quote. Never offer writes after reading history.
async function historyAnswer(
	request: (history: unknown[], declarations: CommandTool[]) => Promise<Response>,
	history: unknown[],
	tools: ReadTool[],
	diagnostics?: Diagnostics,
): Promise<AgentResult> {
	for (let i = 0; i < 2; i++) {
		const raw = await readResponse(await request(history, tools), diagnostics);
		const next = await readCalls(raw, tools, diagnostics);
		if (!next) return { text: readCompletion(raw) };
		history.push(...next.turns);
	}
	return { text: readCompletion(await readResponse(await request(history, []), diagnostics)) };
}

async function readCalls(raw: unknown, tools: ReadTool[], diagnostics?: Diagnostics) {
	const turn = calls.parse(raw).candidates[0]?.content;
	if (!turn) throw new Error("Missing model turn");
	const requested = turn.parts.flatMap((p) => (p.functionCall ? [p.functionCall] : []));
	if (!requested.length) return;
	if (requested.length > 3 || new Set(requested.map((c) => c.name)).size !== requested.length)
		throw new Error("Tool limit");
	const validated = requested.map((call) => {
		const tool = tools.find((t) => t.name === call.name);
		if (!tool || (!tool.parametersJsonSchema && Object.keys(call.args ?? {}).length))
			throw new Error("Unknown tool");
		return { tool, call };
	});
	const parts = await Promise.all(
		validated.map(async ({ tool, call }) => ({
			functionResponse: {
				name: tool.name,
				...(call.id ? { id: call.id } : {}),
				response: {
					output: await (tool.parametersJsonSchema ? tool.read(call.args) : tool.read()).catch(
						() => {
							diagnostics?.failure("conversation_tool_read_failed");
							throw new Error("Tool read failed");
						},
					),
				},
			},
		})),
	);
	return { turns: [turn, { role: "user", parts }], names: requested.map((c) => c.name) };
}
