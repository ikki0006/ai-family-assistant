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

it.each(["text", "repeat", "write"])(
	"can restate one closed batch as data without reopening tools (%s)",
	async (variant) => {
		const final =
			variant === "repeat"
				? callPacket("inventory")
				: Response.json({
						candidates: [{ finishReason: "STOP", content: { parts: [{ text: "回答" }] } }],
					});
		const { ai, run } = binding(final);
		run
			.mockResolvedValueOnce(callPacket("document"))
			.mockResolvedValueOnce(callPacket(variant === "write" ? "save" : "inventory"));
		const read = vi.fn().mockResolvedValue('{"text":"資料の本文"}');
		const inventory = vi.fn();
		const log = { failure: vi.fn(), groupSetup: vi.fn() };
		const task = createGeminiToolAgent(
			ai,
			"family",
			log,
			10000,
		)(
			{
				system: "計画",
				answerSystem: "回答専用",
				messages: [{ role: "user", content: "確認して" }],
			},
			[
				{ name: "document", description: "資料", answerOnly: true, read },
				{ name: "inventory", description: "一覧", read: inventory },
			],
			[{ name: "save", description: "保存" }],
		);
		if (variant === "text") await expect(task).resolves.toEqual({ text: "回答" });
		else {
			await expect(task).rejects.toThrow();
			expect(log.failure).toHaveBeenCalledWith("llm_tool_after_read");
		}
		expect(read).toHaveBeenCalledOnce();
		expect(inventory).not.toHaveBeenCalled();
		expect(run).toHaveBeenCalledTimes(variant === "write" ? 2 : 3);
		if (variant === "write") return;
		const query = run.mock.calls[2]?.[0].query;
		expect(query.tools).toBeUndefined();
		expect(JSON.stringify(query)).toContain("回答専用");
		expect(query.contents.at(-1).parts[0].text).toContain('{"text":"資料の本文"}');
		expect(JSON.stringify(query.contents)).not.toMatch(/functionCall|inventory|save/);
	},
);

it.each(["local", "command", "web", "blocked", "source", "terminal pair", "again", "mixed"])(
	"permits a single local lookup only after source-free guidance (%s)",
	async (variant) => {
		const local = vi.fn().mockResolvedValue("確認済み");
		const source = vi.fn().mockResolvedValue(variant);
		const { ai, run } = binding(
			Response.json({
				candidates: [{ finishReason: "STOP", content: { parts: [{ text: "回答" }] } }],
			}),
		);
		const isolated = ["blocked", "source", "terminal pair"].includes(variant);
		run.mockResolvedValueOnce(
			callPacket("reference", variant === "terminal pair" ? "calendar" : "history"),
		);
		if (variant === "again") run.mockResolvedValueOnce(callPacket("reference", "history"));
		else if (variant === "mixed") run.mockResolvedValueOnce(callPacket("history", "save"));
		else if (!isolated)
			run.mockResolvedValueOnce(
				callPacket(variant === "command" ? "save" : variant === "web" ? "search_web" : "inventory"),
			);
		const task = createGeminiToolAgent(
			ai,
			"family",
			undefined,
			10000,
		)(
			{
				system: "計画",
				answerSystem: "回答専用",
				messages: [{ role: "user", content: "確認して" }],
			},
			[
				{
					name: "reference",
					description: "資料",
					answerOnly: true,
					read: source,
					unavailable: (text) =>
						text === "blocked" ? "stop" : text === "source" ? undefined : "retry",
				},
				{ name: "history", description: "履歴", history: true, read: async () => "会話" },
				{ name: "inventory", description: "一覧", read: local },
				{ name: "calendar", description: "予定", answerOnly: true, read: async () => "共有範囲" },
			],
			[
				{ name: "save", description: "保存", afterRead: "inventory" },
				{ name: "search_web", description: "外部検索" },
			],
		);
		if (variant === "command" || variant === "web" || variant === "mixed")
			await expect(task).rejects.toThrow();
		else await expect(task).resolves.toEqual({ text: "回答" });
		expect(source).toHaveBeenCalledOnce();
		expect(local).toHaveBeenCalledTimes(variant === "local" ? 1 : 0);
		const next = run.mock.calls[1]?.[0].query.tools;
		if (isolated) expect(next).toBeUndefined();
		else
			expect(next[0].functionDeclarations.map((t: { name: string }) => t.name)).toEqual([
				"inventory",
				"calendar",
			]);
		if (variant === "local" || variant === "again") {
			expect(run.mock.calls[2]?.[0].query.tools).toBeUndefined();
			expect(run).toHaveBeenCalledTimes(3);
		}
	},
);

it.each(["answer", "write", "read", "unknown"])(
	"ends a multi-source read with labelled data and no plan to replay (%s)",
	async (variant) => {
		const answer = () =>
			Response.json({
				candidates: [
					{ finishReason: "STOP", content: { parts: [{ text: "変更はできません。" }] } },
				],
			});
		const { ai, run } = binding(answer());
		run.mockResolvedValueOnce(callPacket("history", "shared"));
		if (variant !== "answer") run.mockResolvedValueOnce(callPacket(variant));
		const history = vi.fn().mockResolvedValue("過去の条件");
		const shared = vi.fn().mockResolvedValue("公開範囲の記録");
		const other = vi.fn();
		const task = createGeminiToolAgent(
			ai,
			"family",
			undefined,
			10000,
		)(
			{
				system: "計画",
				answerSystem: "回答専用",
				messages: [{ role: "user", content: "変更できる？" }],
			},
			[
				{ name: "history", description: "履歴", history: true, read: history },
				{ name: "shared", description: "共有情報", answerOnly: true, read: shared },
				{ name: "read", description: "別の照会", read: other },
			],
			[{ name: "write", description: "変更" }],
		);
		if (variant === "write" || variant === "unknown") await expect(task).rejects.toThrow();
		else await expect(task).resolves.toEqual({ text: "変更はできません。" });
		expect(run).toHaveBeenCalledTimes(variant === "read" ? 3 : 2);
		expect(history).toHaveBeenCalledOnce();
		expect(shared).toHaveBeenCalledOnce();
		expect(other).not.toHaveBeenCalled();
		for (const [request] of run.mock.calls.slice(1)) {
			const query = request.query;
			expect(query.tools).toBeUndefined();
			expect(JSON.stringify(query.systemInstruction)).toContain("回答専用");
			const content = JSON.stringify(query.contents);
			expect(content).not.toMatch(/functionCall|functionResponse|write/);
			expect(content).toContain("過去の条件");
			expect(content).toContain("公開範囲の記録");
			expect(content).toContain("変更できる？");
		}
	},
);
