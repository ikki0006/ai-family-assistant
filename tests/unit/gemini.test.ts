import { afterEach, expect, it, vi } from "vitest";
import { answerWithSearch } from "../../src/application/conversation/answer-with-search";
import { IncompleteGenerationError } from "../../src/application/ports/text-generator";
import {
	createGeminiTextGenerator,
	createGeminiToolAgent,
} from "../../src/infrastructure/ai/gemini-text-generator";
import { diagnostics } from "../../src/infrastructure/observability/diagnostics";

afterEach(() => vi.restoreAllMocks());

function binding(response: Response) {
	const run = vi.fn().mockResolvedValue(response);
	return { run, ai: { gateway: () => ({ run }) } as unknown as Ai };
}

it("always routes inference through the budget gateway with no logs, cache, retry or fallback", async () => {
	const { run, ai } = binding(
		Response.json({
			candidates: [{ finishReason: "STOP", content: { parts: [{ text: "こんにちは" }] } }],
		}),
	);
	expect(
		await createGeminiTextGenerator(ai, "family").generate({
			system: "test",
			messages: [{ role: "user", content: "質問" }],
		}),
	).toBe("こんにちは");
	expect(run).toHaveBeenCalledExactlyOnceWith(
		{
			provider: "google-ai-studio",
			endpoint: "v1beta/models/gemini-helium:generateContent",
			headers: { "Content-Type": "application/json", "cf-aig-byok-alias": "default" },
			query: {
				systemInstruction: { parts: [{ text: "test" }] },
				contents: [{ role: "user", parts: [{ text: "質問" }] }],
				generationConfig: {
					maxOutputTokens: 2048,
					thinkingConfig: { thinkingLevel: "low", includeThoughts: false },
				},
			},
		},
		expect.objectContaining({
			signal: expect.any(AbortSignal),
			gateway: {
				id: "family",
				skipCache: true,
				collectLog: false,
				requestTimeoutMs: 120_000,
			},
		}),
	);
});

it("refuses missing gateway configuration instead of bypassing budget controls", () => {
	const { ai, run } = binding(Response.json({}));
	expect(() => createGeminiTextGenerator(ai, " ")).toThrow("Missing AI Gateway");
	expect(run).not.toHaveBeenCalled();
});

it.each([401, 402, 403, 429, 500])(
	"stops on HTTP %i without leaking errors or retrying",
	async (status) => {
		const output = vi.spyOn(console, "error").mockImplementation(() => {});
		const { ai, run } = binding(new Response("private provider detail", { status }));
		await expect(
			createGeminiTextGenerator(ai, "family", diagnostics).generate({
				system: "test",
				messages: [{ role: "user", content: "private input" }],
			}),
		).rejects.toThrow(
			[402, 429].includes(status) ? "AI usage limit reached" : "Gemini generation failed",
		);
		expect(run).toHaveBeenCalledOnce();
		expect(JSON.stringify(output.mock.calls)).not.toContain("private");
		if ([402, 429].includes(status))
			expect(JSON.stringify(output.mock.calls)).toContain("llm_rate_or_budget_limited");
	},
);

it.each([
	{},
	{ candidates: [] },
	{ candidates: [{ finishReason: "STOP", content: { parts: [{ text: " " }] } }] },
	{
		candidates: [
			{ finishReason: "MAX_TOKENS", content: { parts: [{ text: "partial private answer" }] } },
		],
	},
	{ candidates: [{ finishReason: "SAFETY" }] },
])("rejects malformed or empty output", async (body) => {
	const { ai } = binding(Response.json(body));
	await expect(
		createGeminiTextGenerator(ai, "family").generate({
			system: "test",
			messages: [{ role: "user", content: "test" }],
		}),
	).rejects.toThrow("Gemini generation failed");
});

it("passes a 120 second cancellation signal into the provider", async () => {
	const controller = new AbortController();
	const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(controller.signal);
	const run = vi.fn().mockImplementation(
		async (_input, options) =>
			new Promise((_resolve, reject) => {
				options.signal.addEventListener("abort", () => reject(new Error("private detail")), {
					once: true,
				});
			}),
	);
	const promise = createGeminiTextGenerator(
		{ gateway: () => ({ run }) } as unknown as Ai,
		"family",
	).generate({
		system: "test",
		messages: [{ role: "user", content: "test" }],
	});
	const result = expect(promise).rejects.toThrow("Gemini generation failed");
	controller.abort();
	await result;
	expect(timeout).toHaveBeenCalledWith(120_000);
	expect(run).toHaveBeenCalledOnce();
});

it("maps assistant history to Gemini model turns and excludes thought parts", async () => {
	const { run, ai } = binding(
		Response.json({
			candidates: [
				{
					finishReason: "STOP",
					content: {
						parts: [{ text: "private thought", thought: true }, { text: "回答" }, { text: "です" }],
					},
				},
			],
		}),
	);
	const result = await createGeminiTextGenerator(ai, "family").generate({
		system: "rules",
		messages: [
			{ role: "assistant", content: "past" },
			{ role: "user", content: "question" },
		],
	});
	expect(result).toBe("回答です");
	expect(run.mock.calls[0]?.[0].query.contents).toEqual([
		{ role: "model", parts: [{ text: "past" }] },
		{ role: "user", parts: [{ text: "question" }] },
	]);
	expect(JSON.stringify(run.mock.calls)).not.toContain("/no_think");
});

it("uses Helium throughout a web search turn", async () => {
	const response = (text: string) =>
		Response.json({
			candidates: [{ finishReason: "STOP", content: { parts: [{ text }] } }],
		});
	const { run, ai } = binding(response("回答"));
	run.mockResolvedValueOnce(response('{"query":"施設"}'));
	const answer = await answerWithSearch(
		{ system: "rules", messages: [{ role: "user", content: "営業時間は？" }] },
		createGeminiTextGenerator(ai, "family"),
		{ search: async () => [{ title: "施設", url: "https://example.com", content: "営業中" }] },
		async () => true,
		0,
	);
	expect(answer.text).toContain("回答");
	expect(run.mock.calls.map(([request]) => request.endpoint)).toEqual([
		"v1beta/models/gemini-helium:generateContent",
		"v1beta/models/gemini-helium:generateContent",
	]);
});

it.each(["search_web", "save", "unavailable", "isolated"] as const)(
	"validates mixed calls before reading and defers only an offered public lookup (%s)",
	async (variant) => {
		const packet = (names: string[]) =>
			Response.json({
				candidates: [
					{
						finishReason: "STOP",
						content: {
							role: "model",
							parts: names.map((name, i) => ({ functionCall: { name, id: String(i), args: {} } })),
						},
					},
				],
			});
		const { run, ai } = binding(packet(["search_web"]));
		run.mockResolvedValueOnce(packet([variant === "save" ? "save" : "search_web", "inventory"]));
		const read = vi.fn().mockResolvedValue("確認できた候補");
		const task = createGeminiToolAgent(
			ai,
			"family",
			undefined,
			10000,
		)(
			{ system: "test", messages: [{ role: "user", content: "候補を比べて" }] },
			[
				{
					name: "inventory",
					description: "候補",
					read,
					...(variant === "isolated" ? { answerOnly: true as const } : {}),
				},
			],
			[
				{ name: "save", description: "記録" },
				{ name: "change", description: "変更", afterRead: "inventory" },
				...(variant === "unavailable" ? [] : [{ name: "search_web", description: "検索" }]),
			],
		);
		if (variant !== "search_web") {
			await expect(task).rejects.toThrow();
			expect(read).not.toHaveBeenCalled();
			return;
		}
		expect(await task).toEqual({ call: { name: "search_web", args: {} } });
		expect(read).toHaveBeenCalledOnce();
		const query = run.mock.calls[1]?.[0].query;
		expect(
			query.contents
				.at(-1)
				.parts.map((p: { functionResponse: { id: string } }) => p.functionResponse.id),
		).toEqual(["0", "1"]);
		expect(JSON.stringify(query.contents.at(-1))).toContain("未実行");
		expect(JSON.stringify(query.contents.at(-1))).toContain("確認できた候補");
		expect(query.tools[0].functionDeclarations.map((t: { name: string }) => t.name)).toEqual([
			"search_web",
		]);
	},
);

it.each(["empty", "arguments", "ordinary", "mixed", "change", "limit"])(
	"combines only repeated empty calls for one offered lookup (%s)",
	async (variant) => {
		const name = variant === "change" ? "save" : "search_web";
		const parts = Array.from({ length: variant === "limit" ? 4 : 2 }, (_, i) => ({
			functionCall: {
				name: variant === "mixed" && i === 1 ? "save" : name,
				args: variant === "arguments" && i === 1 ? { subject: "架空公園" } : {},
			},
		}));
		const { run, ai } = binding(
			Response.json({ candidates: [{ finishReason: "STOP", content: { role: "model", parts } }] }),
		);
		const task = createGeminiToolAgent(
			ai,
			"family",
			undefined,
			10000,
		)(
			{ system: "test", messages: [{ role: "user", content: "候補ごとに確認して" }] },
			[],
			[
				{
					name: "search_web",
					description: "調査",
					...(variant === "ordinary" ? {} : { singleLookup: true as const }),
				},
				{ name: "save", description: "記録" },
			],
		);
		if (variant === "empty") expect(await task).toEqual({ call: { name: "search_web", args: {} } });
		else await expect(task).rejects.toThrow();
		expect(run).toHaveBeenCalledTimes(1);
	},
);

it.each([true, false])(
	"combines final-only evidence with preselected family reads without enabling another tool call (first=%s)",
	async (first) => {
		const names = ["document", "inventory"];
		if (!first) names.reverse();
		const { ai, run } = binding(
			Response.json({
				candidates: [
					{ finishReason: "STOP", content: { role: "model", parts: [{ text: "比較結果" }] } },
				],
			}),
		);
		run.mockResolvedValueOnce(
			Response.json({
				candidates: [
					{
						finishReason: "STOP",
						content: {
							role: "model",
							parts: names.map((name) => ({ functionCall: { name, args: {} } })),
						},
					},
				],
			}),
		);
		const result = await createGeminiToolAgent(
			ai,
			"family",
			undefined,
			10000,
		)(
			{ system: "test", messages: [{ role: "user", content: "準備できた？" }] },
			[
				{ name: "document", description: "案内", answerOnly: true, read: async () => "必要品" },
				{ name: "inventory", description: "確認", read: async () => "準備済み" },
			],
			[
				{ name: "save", description: "登録" },
				{ name: "search_web", description: "検索" },
			],
		);
		expect(result).toEqual({ text: "比較結果" });
		const request = run.mock.calls[1]?.[0].query;
		expect(request.tools).toBeUndefined();
		expect(JSON.stringify(request.contents)).toContain("必要品");
		expect(JSON.stringify(request.contents)).toContain("準備済み");
		expect(run).toHaveBeenCalledTimes(2);
	},
);

it("keeps one final-only guard per source even with distinct arguments", async () => {
	const { ai } = binding(
		Response.json({
			candidates: [
				{
					finishReason: "STOP",
					content: {
						role: "model",
						parts: ["a", "b"].map((query) => ({
							functionCall: { name: "document", args: { query } },
						})),
					},
				},
			],
		}),
	);
	const read = vi.fn();
	await expect(
		createGeminiToolAgent(
			ai,
			"family",
			undefined,
			10000,
		)(
			{ system: "test", messages: [{ role: "user", content: "資料を比較" }] },
			[
				{
					name: "document",
					description: "資料",
					answerOnly: true,
					parametersJsonSchema: { type: "object" },
					read,
				},
			],
			[],
		),
	).rejects.toThrow();
	expect(read).not.toHaveBeenCalled();
});

it.each([
	"oversized",
	"duplicate",
	"second-limit",
	"write",
	"unknown",
	"isolated",
	"disallowed-web",
	"late-write",
])(
	"reselects ordinary reads once without executing the rejected batch or inheriting write access (%s)",
	async (variant) => {
		const packet = (names: string[]) =>
			Response.json({
				candidates: [
					{
						finishReason: "STOP",
						content: {
							role: "model",
							parts: names.map((name, i) => ({ functionCall: { name, id: String(i), args: {} } })),
						},
					},
				],
			});
		const { run, ai } = binding(
			Response.json({
				candidates: [
					{ finishReason: "STOP", content: { role: "model", parts: [{ text: "完了" }] } },
				],
			}),
		);
		const invalid = (
			{
				write: "save",
				unknown: "unknown",
				isolated: "document",
				"disallowed-web": "search_web",
			} as Record<string, string>
		)[variant];
		const rejected = variant === "oversized" ? ["a", "b", "c", "d"] : ["a", "a", invalid ?? "c"];
		run
			.mockResolvedValueOnce(packet(rejected))
			.mockResolvedValueOnce(
				packet(variant === "second-limit" ? rejected : [variant === "late-write" ? "save" : "b"]),
			);
		const read = vi.fn().mockResolvedValue("在庫");
		const task = createGeminiToolAgent(
			ai,
			"family",
			undefined,
			10000,
		)(
			{ system: "test", messages: [{ role: "user", content: "準備してある物は？" }] },
			[
				...["a", "b", "c", "d"].map((name) => ({ name, description: "確認", read })),
				{ name: "document", description: "資料", read, answerOnly: true },
			],
			[
				{ name: "save", description: "登録" },
				{ name: "update", description: "更新", afterRead: "b" },
			],
		);
		if (variant === "oversized" || variant === "duplicate") {
			expect(await task).toEqual({ text: "完了" });
			expect(read).toHaveBeenCalledOnce();
			const retry = run.mock.calls[1]?.[0].query;
			expect(
				retry.contents
					.at(-1)
					.parts.map((part: { functionResponse: { id: string } }) => part.functionResponse.id),
			).toEqual(rejected.map((_, i) => String(i)));
			expect(JSON.stringify(retry.tools)).not.toContain("save");
			expect(JSON.stringify(run.mock.calls[2]?.[0].query.tools)).not.toContain("update");
			expect(run).toHaveBeenCalledTimes(3);
		} else {
			await expect(task).rejects.toThrow();
			expect(read).not.toHaveBeenCalled();
			expect(run).toHaveBeenCalledTimes(invalid ? 1 : 2);
		}
	},
);

it.each([true, false])(
	"distinguishes a truncated reply before parsing any tool calls (offered=%s)",
	async (offered) => {
		const { ai, run } = binding(
			Response.json({
				candidates: [
					{
						finishReason: "MAX_TOKENS",
						content: { parts: [{ text: "途中" }, { functionCall: { name: "read", args: {} } }] },
					},
				],
			}),
		);
		const read = vi.fn();
		await expect(
			createGeminiToolAgent(
				ai,
				"family",
				undefined,
				10000,
			)(
				{ system: "rules", messages: [{ role: "user", content: "確認" }] },
				offered ? [{ name: "read", description: "確認", read }] : [],
				[],
			),
		).rejects.toBeInstanceOf(IncompleteGenerationError);
		expect(run).toHaveBeenCalledOnce();
		expect(read).not.toHaveBeenCalled();
	},
);

function callPacket(...names: string[]) {
	return Response.json({
		candidates: [
			{
				finishReason: "STOP",
				content: {
					role: "model",
					parts: names.map((name) => ({ functionCall: { name, args: {} } })),
				},
			},
		],
	});
}

it.each(["direct", "again", "write", "web"])(
	"validates a standalone read collision before any execution (%s)",
	async (variant) => {
		const { ai, run } = binding(callPacket("summary", "inventory"));
		run
			.mockResolvedValueOnce(
				callPacket(
					"summary",
					variant === "write" ? "save" : variant === "web" ? "search_web" : "inventory",
				),
			)
			.mockResolvedValueOnce(
				variant === "again" ? callPacket("summary", "inventory") : callPacket("summary"),
			);
		const summary = vi.fn().mockResolvedValue("回答");
		const inventory = vi.fn();
		const log = { failure: vi.fn(), groupSetup: vi.fn() };
		const task = createGeminiToolAgent(
			ai,
			"family",
			log,
			10000,
		)(
			{ system: "test", messages: [{ role: "user", content: "確認して" }] },
			[
				{ name: "summary", description: "単独", answerOnly: "direct", read: summary },
				{ name: "inventory", description: "一覧", read: inventory },
			],
			[
				{ name: "save", description: "登録" },
				{ name: "search_web", description: "検索", parametersJsonSchema: { type: "object" } },
			],
		);
		if (variant === "direct") {
			expect(await task).toEqual({ text: "回答" });
			expect(summary).toHaveBeenCalledOnce();
			expect(JSON.stringify(run.mock.calls[1]?.[0].query.tools)).not.toContain("save");
		} else {
			await expect(task).rejects.toThrow();
			expect(summary).not.toHaveBeenCalled();
			expect(log.failure).toHaveBeenCalledWith("llm_tool_combination");
		}
		expect(inventory).not.toHaveBeenCalled();
		expect(run).toHaveBeenCalledTimes(variant === "write" || variant === "web" ? 1 : 2);
	},
);

it("requires text after final evidence and never executes a late tool", async () => {
	const { ai, run } = binding(callPacket("inventory"));
	run.mockResolvedValueOnce(callPacket("document"));
	const log = { failure: vi.fn(), groupSetup: vi.fn() };
	const read = vi.fn();
	await expect(
		createGeminiToolAgent(
			ai,
			"family",
			log,
			10000,
		)(
			{ system: "test", messages: [{ role: "user", content: "案内を確認" }] },
			[
				{ name: "document", description: "資料", answerOnly: true, read: async () => "案内" },
				{ name: "inventory", description: "確認", read },
			],
			[],
		),
	).rejects.toThrow();
	const final = run.mock.calls[1]?.[0].query;
	expect(final.tools).toBeUndefined();
	expect(JSON.stringify(final)).toContain("照会終了");
	expect(log.failure).toHaveBeenCalledWith("llm_tool_after_read");
	expect(read).not.toHaveBeenCalled();
});

it.each(["lookup", "only", "read-only", "change-alone", "text", "indirect", "conflict"])(
	"orders a prerequisite before an isolated lookup (%s)",
	async (variant) => {
		const read = vi.fn().mockResolvedValue("isolated contents");
		const inventory = vi.fn().mockResolvedValue("available");
		const { run, ai } = binding(
			Response.json({
				candidates: [
					{ finishReason: "STOP", content: { role: "model", parts: [{ text: "確認済み" }] } },
				],
			}),
		);
		run.mockResolvedValueOnce(callPacket("window", "inventory"));
		if (variant === "lookup")
			run.mockResolvedValueOnce(callPacket("search_web", "change", "window"));
		if (variant === "only") run.mockResolvedValueOnce(callPacket("window"));
		if (variant === "text")
			run.mockResolvedValueOnce(
				Response.json({
					candidates: [
						{ finishReason: "STOP", content: { role: "model", parts: [{ text: "未確認" }] } },
					],
				}),
			);
		if (variant === "indirect")
			run
				.mockResolvedValueOnce(callPacket("memory"))
				.mockResolvedValueOnce(callPacket("search_web"));
		if (variant === "conflict")
			run.mockResolvedValueOnce(
				Response.json({
					candidates: [
						{
							finishReason: "STOP",
							content: {
								role: "model",
								parts: [
									{ functionCall: { name: "search_web", args: { availability: { days: 3 } } } },
								],
							},
						},
					],
				}),
			);
		if (variant === "change-alone") run.mockResolvedValueOnce(callPacket("change"));
		const task = createGeminiToolAgent(
			ai,
			"family",
			undefined,
			10000,
		)(
			{ system: "test", messages: [{ role: "user", content: "準備の相談" }] },
			[
				{
					name: "window",
					description: "空き",
					lookupArgument: "availability",
					answerOnly: true,
					parametersJsonSchema: {},
					read,
				},
				{ name: "inventory", description: "一覧", read: inventory },
				{ name: "memory", description: "記憶", read: async () => "家族" },
			],
			[
				{ name: "search_web", description: "検索" },
				...(variant === "read-only"
					? []
					: [{ name: "change", description: "提案", afterRead: "inventory" }]),
			],
		);
		if (variant === "change-alone" || variant === "conflict") await expect(task).rejects.toThrow();
		else if (variant === "indirect")
			expect(await task).toEqual({ call: { name: "search_web", args: { availability: {} } } });
		else if (variant === "lookup")
			expect(await task).toEqual({
				call: { name: "change", args: {} },
				lookup: { name: "search_web", args: { availability: {} } },
			});
		else expect(await task).toEqual({ text: "確認済み" });
		expect(inventory).toHaveBeenCalledOnce();
		expect(read).toHaveBeenCalledTimes(
			["lookup", "change-alone", "indirect", "conflict"].includes(variant) ? 0 : 1,
		);
		if (variant !== "read-only" && variant !== "text")
			expect(JSON.stringify(run.mock.calls[1]?.[0].query)).not.toContain("isolated contents");
	},
);
