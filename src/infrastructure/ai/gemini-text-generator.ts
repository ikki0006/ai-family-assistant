import { z } from "zod";
import type { GenerationInput } from "../../application/conversation/conversation";
import type { Diagnostics } from "../../application/ports/diagnostics";
import type { AgentResult, CommandTool, ReadTool } from "../../application/ports/read-tools";
import type { TextGenerator } from "../../application/ports/text-generator";
import {
	AiUsageLimitError,
	IncompleteGenerationError,
} from "../../application/ports/text-generator";
import { infer } from "./inference-retry";

class ModelFailure extends Error {
	constructor(
		readonly code:
			| "llm_tool_limit"
			| "llm_tool_duplicate"
			| "llm_tool_after_read"
			| "llm_tool_combination"
			| "llm_unexpected_tool"
			| "llm_empty_response",
	) {
		super(code);
	}
}
import { GEMINI_MODEL } from "./turn-usage";
export { GEMINI_MODEL };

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
		const deadline = Date.now() + timeoutMs;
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
			const request = (turns: unknown[], declarations: CommandTool[]) => {
				const final = turns !== history && declarations.length === 0;
				const system = final
					? `${input.system}\n照会終了。これ以降は関数呼出し不可。取得した結果を使い、未確認の範囲を区別して、今回の質問への回答だけを返す。`
					: input.system;
				return infer(diagnostics?.usage, signal, deadline, () =>
					ai.gateway(gatewayId).run(
						{
							provider: "google-ai-studio",
							endpoint: `v1beta/models/${GEMINI_MODEL}:generateContent`,
							headers: { "Content-Type": "application/json", "cf-aig-byok-alias": "default" },
							query: {
								systemInstruction: { parts: [{ text: system }] },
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
					),
				);
			};
			return await runTurns(request, history, tools, commands, diagnostics);
		} catch (error) {
			if (error instanceof AiUsageLimitError) throw error;
			diagnostics?.failure(failureCode(error, signal.aborted));
			if (error instanceof IncompleteGenerationError) throw error;
			// Provider exceptions and response bodies may contain private data.
			throw new Error("Gemini generation failed");
		}
	};
}

function failureCode(error: unknown, aborted: boolean) {
	if (error instanceof ModelFailure) return error.code;
	if (
		error instanceof IncompleteGenerationError ||
		error instanceof z.ZodError ||
		error instanceof SyntaxError
	)
		return "llm_invalid_response";
	return aborted ? "llm_timeout" : "llm_generation_failed";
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
		if (response.status === 402 || response.status === 429)
			throw new AiUsageLimitError(response.status);
		throw new Error("AI request rejected");
	}
	const result = await response.json<{ usageMetadata?: unknown }>();
	diagnostics?.usage?.record(GEMINI_MODEL, result?.usageMetadata);
	if (truncated.safeParse(result).success)
		throw new IncompleteGenerationError("Gemini generation failed");
	return result;
}
const truncated = z.object({
	candidates: z.tuple([z.object({ finishReason: z.literal("MAX_TOKENS") })]),
});
function readCompletion(raw: unknown) {
	const answer = completion
		.parse(raw)
		.candidates[0]?.content.parts.filter((part) => !part.thought)
		.map((part) => part.text ?? "")
		.join("")
		.trim();
	if (!answer) throw new ModelFailure("llm_empty_response");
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
// Normalize only offered calls, without executing any of them. A local window
// and one independent addition may accompany a single public lookup. The command
// parser still validates both before any external input or operation.
function combineLookup(
	requests: ModelCall[],
	allowed: CommandTool[],
	reads: ReadTool[],
): Exclude<AgentResult, { text: string }> | undefined {
	const search = requests.find((c) => c.name === "search_web");
	if (!search || !allowed.some((t) => t.name === search.name && !t.singleLookup)) return;
	const lookup = { name: search.name, args: { ...search.args } };
	const change = requests.find(
		(c) => c.name !== search.name && allowed.some((t) => t.name === c.name),
	);
	for (const call of requests) {
		if (call === search || call === change) continue;
		const key = reads.find((t) => t.name === call.name)?.lookupArgument;
		if (!key || !call.args || Object.hasOwn(lookup.args, key)) return;
		lookup.args[key] = call.args;
	}
	return change
		? { call: { name: change.name, args: change.args ?? {} }, lookup }
		: { call: lookup };
}
function selectedCommand(
	raw: unknown,
	allowed: CommandTool[],
	reads: ReadTool[],
): Exclude<AgentResult, { text: string }> | undefined {
	const parts = calls.parse(raw).candidates[0]?.content.parts ?? [];
	const requests = parts.flatMap((p) => (p.functionCall ? [p.functionCall] : []));
	const call = requests[0];
	const command = allowed.find((t) => t.name === call?.name);
	if (!call) return;
	// Some models emit one empty call per candidate. The server selects all
	// candidates in one pass. Never coalesce distinct arguments or operations.
	if (requests.length !== 1 && !(command && sameLookup(command, requests)))
		return requests.length <= 3 ? combineLookup(requests, allowed, reads) : undefined;
	if (!command) return;
	return { call: { name: call.name, args: call.args ?? {} } };
}

function sameLookup(
	command: CommandTool,
	requests: { name: string; args?: Record<string, unknown> | undefined }[],
) {
	return (
		command.singleLookup &&
		command.name === "search_web" &&
		requests.length <= 3 &&
		requests.every((r) => r.name === command.name && Object.keys(r.args ?? {}).length === 0)
	);
}
type ReadRequest = { tool: ReadTool; call: ModelCall };
type DeferredWindow = ReadRequest & { response: { output: string } };
// A window read would close the tool round. When paired with one prerequisite,
// resolve that prerequisite alone before an independent, confirmable proposal.
// No calendar result is available to the model selecting a change.
function deferredWindow(batch: ReadRequest[], initial: CommandTool[], lookupAllowed: boolean) {
	if (!lookupAllowed || batch.length !== 2) return;
	if (!batch.some(({ tool }) => initial.some((cmd) => cmd.afterRead === tool.name))) return;
	const entry = batch.find(({ tool }) => tool.lookupArgument && tool.answerOnly === true);
	if (entry)
		return {
			...entry,
			response: {
				output: `未実行。調査にはsearch_web（独立した追加は同時指定）。${entry.tool.lookupArgument}はサーバーが補う。照会だけなら再指定。`,
			},
		};
}
function completeLookup(result: Exclude<AgentResult, { text: string }>, pending?: DeferredWindow) {
	const key = pending?.tool.lookupArgument;
	if (!key || !pending) return result;
	const lookup = result.lookup ?? result.call;
	if (lookup.name !== "search_web" || !pending.call.args)
		throw new ModelFailure("llm_tool_combination");
	const supplied = lookup.args[key];
	if (supplied !== undefined && !sameArguments(supplied, pending.call.args))
		throw new ModelFailure("llm_tool_combination");
	lookup.args[key] = pending.call.args;
	return result;
}
function sameArguments(value: unknown, args: Record<string, unknown>) {
	return (
		!!value &&
		typeof value === "object" &&
		Object.keys(value).length === Object.keys(args).length &&
		Object.entries(args).every(
			([key, v]) => Object.hasOwn(value, key) && Reflect.get(value, key) === v,
		)
	);
}
function offerTools(tools: CommandTool[], diagnostics?: Diagnostics) {
	for (const tool of tools) diagnostics?.tool?.(tool.name, true);
}
async function runTurns(
	request: (history: unknown[], declarations: CommandTool[]) => Promise<Response>,
	history: unknown[],
	tools: ReadTool[],
	commands: CommandTool[],
	diagnostics?: Diagnostics,
): Promise<AgentResult> {
	let turns = history;
	let available = tools;
	let initial = commands;
	let allowed = commands.filter((t) => !t.afterRead);
	const seen = new Set<string>();
	let repaired = false;
	let postponed: DeferredWindow | undefined;
	const inputs: string[] = [];
	function completed(result: AgentResult) {
		for (const name of inputs) diagnostics?.evidence?.(name, "included");
		return result;
	}
	offerTools([...tools, ...allowed], diagnostics);
	// Reads can refine the next lookup. A write can only follow its own initial inventory.
	for (let round = 0; round < 3; round++) {
		const raw = await readResponse(await request(turns, [...available, ...allowed]), diagnostics);
		const command = selectedCommand(raw, allowed, available);
		if (command) return completeLookup(command, postponed);
		const next = await readCalls(
			raw,
			available,
			allowed,
			seen,
			!repaired && round < 2,
			initial,
			diagnostics,
		);
		initial = [];
		if (!next && !postponed) return completed({ text: readCompletion(raw) });
		if (!next || next === "repeat") break;
		if (next.directReply !== undefined) return { text: next.directReply };
		repaired ||= "replan" in next;
		postponed = remainingWindow(postponed, next.postponed, next.names);
		inputs.push(...next.names);
		turns = [...turns, ...next.turns];
		if (next.answerOnly) break;
		allowed = followupCommands(commands, next.names, round, next.deferred);
		available = remainingReads(tools, seen);
	}
	await finishWindow(postponed, inputs, diagnostics);
	return completed(finalAnswer(await readResponse(await request(turns, []), diagnostics)));
}

async function finishWindow(
	pending: DeferredWindow | undefined,
	inputs: string[],
	diagnostics?: Diagnostics,
) {
	if (!pending) return;
	// Discard premature text and complete the original read for the tools-off answer.
	pending.response.output = await executeRead(pending, diagnostics);
	diagnostics?.tool?.(pending.tool.name);
	diagnostics?.evidence?.(pending.tool.name, "returned");
	inputs.push(pending.tool.name);
}
function remainingWindow(
	previous: DeferredWindow | undefined,
	current: DeferredWindow | undefined,
	names: string[],
) {
	return previous && !names.includes(previous.tool.name) ? previous : current;
}
function finalAnswer(final: unknown): AgentResult {
	if (calls.parse(final).candidates[0]?.content.parts.some((part) => part.functionCall))
		throw new ModelFailure("llm_tool_after_read");
	return { text: readCompletion(final) };
}

function remainingReads(tools: ReadTool[], seen: Set<string>) {
	return tools.filter((t) => t.parametersJsonSchema || !seen.has(t.name));
}

function followupCommands(
	commands: CommandTool[],
	reads: string[],
	round: number,
	deferred: boolean,
) {
	const firstInventory = round === 0 && !deferred;
	return commands.filter(
		(t) =>
			t.name === "search_web" ||
			(firstInventory && reads.length === 1 && t.afterRead && t.afterRead === reads[0]),
	);
}

// A parallel search cannot use evidence from its own batch. Return an
// explicit deferral in the original tool-call order. Only a later standalone
// request can enter the application's normal authorization and search path.
const deferredLookup: ReadTool = {
	name: "search_web",
	description: "",
	parametersJsonSchema: {},
	read: async () =>
		"未実行。今回の家族内の照会結果を先に確認し、それでも公開情報が必要なら対象と必要な期間を再指定して検索を単独で依頼してください。",
};
// Validate the complete plan before reading. A rejected plan never contributes
// evidence. Only offered reads can be reselected and only within the round budget.
type ModelCall = {
	name: string;
	id?: string | undefined;
	args?: Record<string, unknown> | undefined;
};
function batchIssue(requests: ModelCall[], tools: ReadTool[], keys: string[]) {
	if (requests.length > 3) return "llm_tool_limit";
	if (new Set(keys).size !== keys.length) return "llm_tool_duplicate";
	if (
		requests.length > 1 &&
		requests.some((c) => tools.some((t) => t.name === c.name && t.answerOnly === "direct"))
	)
		return "llm_tool_combination";
}
function replanReads(
	turn: unknown,
	requests: ModelCall[],
	tools: ReadTool[],
	commands: CommandTool[],
	issue: NonNullable<ReturnType<typeof batchIssue>>,
) {
	const lookup = commands.find((c) => c.name === "search_web");
	const publicLookup = lookup?.parametersJsonSchema && !lookup.singleLookup;
	const standalone = requests.filter((c) =>
		tools.some((t) => t.name === c.name && t.answerOnly === "direct"),
	);
	const eligible =
		requests.length <= 6 &&
		standalone.length <= 1 &&
		requests.every((c) =>
			c.name === "search_web"
				? publicLookup && !standalone.length
				: tools.some((t) => t.name === c.name && t.answerOnly !== true),
		);
	if (!eligible) throw new ModelFailure(issue);
	const hint =
		publicLookup && !standalone.length
			? "必要な公開情報は対象1件を選びsearch_web単独。取得済みなら再検索しない。"
			: "";
	const parts = requests.map(({ name, id }) => ({
		functionResponse: {
			name,
			...(id ? { id } : {}),
			response: {
				output: `組合せが無効で全件未実行。単独指定の照会は他と混ぜず1件だけ。それ以外の照会は重複なしで最大3件。${hint}`,
			},
		},
	}));
	return {
		replan: true,
		postponed: undefined,
		turns: [turn, { role: "user", parts }],
		names: [],
		deferred: true,
		answerOnly: false,
		directReply: undefined,
	};
}
async function executeRead({ tool, call }: ReadRequest, diagnostics?: Diagnostics) {
	diagnostics?.evidence?.(tool.name, "selected");
	try {
		return await (tool.parametersJsonSchema ? tool.read(call.args) : tool.read());
	} catch {
		diagnostics?.evidence?.(tool.name, "failed");
		diagnostics?.failure("conversation_tool_read_failed");
		throw new Error("Tool read failed");
	}
}
async function readCalls(
	raw: unknown,
	tools: ReadTool[],
	commands: CommandTool[],
	seen: Set<string>,
	canRepair: boolean,
	initial: CommandTool[],
	diagnostics?: Diagnostics,
) {
	const turn = calls.parse(raw).candidates[0]?.content;
	if (!turn) throw new Error("Missing model turn");
	const requested = turn.parts.flatMap((p) => (p.functionCall ? [p.functionCall] : []));
	if (!requested.length) return;
	// Final-only tools own one permission check and version stamp per source.
	const keys = requested.map((c) =>
		tools.some((t) => t.name === c.name && !t.answerOnly && t.parametersJsonSchema)
			? JSON.stringify([
					c.name,
					Object.entries(c.args ?? {}).sort(([a], [b]) => a.localeCompare(b)),
				])
			: c.name,
	);
	const issue = batchIssue(requested, tools, keys);
	if (issue) {
		if (canRepair) return replanReads(turn, requested, tools, commands, issue);
		throw new ModelFailure(issue);
	}
	const lookupAllowed = commands.some((t) => t.name === deferredLookup.name);
	const validated = requested.map((call) => {
		const tool =
			lookupAllowed && call.name === deferredLookup.name
				? deferredLookup
				: tools.find((t) => t.name === call.name);
		if (!tool || (!tool.parametersJsonSchema && Object.keys(call.args ?? {}).length))
			throw new ModelFailure("llm_unexpected_tool");
		return { tool, call };
	});
	// Final-only sources can join other family reads selected before any
	// results were seen. Never mix them with even a deferred external lookup.
	if (
		validated.some(({ tool }) => tool.answerOnly) &&
		validated.some(({ tool }) => tool === deferredLookup)
	)
		throw new ModelFailure("llm_unexpected_tool");
	const later = deferredWindow(validated, initial, lookupAllowed);
	// The previous responses are already in the model history. Close a repeated
	// read-only round with a final answer, without replaying the same reads.
	if (keys.every((key) => seen.has(key))) return "repeat";
	const active = validated.filter(({ tool }) => tool !== later?.tool && tool !== deferredLookup);
	const parts = await Promise.all(
		validated.map(async (entry, i) => {
			const { tool, call } = entry;
			const key = keys[i];
			const held = later?.tool === tool;
			if (!held && key) seen.add(key);
			const response = held
				? later.response
				: {
						output:
							tool === deferredLookup ? await tool.read() : await executeRead(entry, diagnostics),
					};
			return {
				functionResponse: { name: tool.name, ...(call.id ? { id: call.id } : {}), response },
			};
		}),
	);
	for (const { tool } of active) {
		diagnostics?.tool?.(tool.name);
		if (tool.answerOnly !== "direct") diagnostics?.evidence?.(tool.name, "returned");
	}
	return {
		directReply:
			validated[0]?.tool.answerOnly === "direct"
				? parts[0]?.functionResponse.response.output
				: undefined,
		answerOnly: active.some(({ tool }) => tool.answerOnly),
		postponed: later,
		turns: [turn, { role: "user", parts }],
		names: active.map(({ tool }) => tool.name),
		deferred: validated.some(({ tool }) => tool === deferredLookup),
	};
}
