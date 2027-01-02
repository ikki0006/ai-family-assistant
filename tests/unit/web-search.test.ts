import { expect, it, vi } from "vitest";
import { answerWithSearch } from "../../src/application/conversation/answer-with-search";
import { createTavilyWebSearch } from "../../src/infrastructure/search/tavily-web-search";
const input = {
	system: "rules",
	messages: [{ role: "user" as const, content: "施設の営業時間を調べて" }],
};
it("skips search and quota for ordinary conversation", async () => {
	const generate = vi.fn().mockResolvedValueOnce('{"query":null}').mockResolvedValueOnce("回答");
	const search = vi.fn();
	const reserve = vi.fn();
	expect((await answerWithSearch(input, { generate }, { search }, reserve, 0)).text).toContain(
		"条件を教えて",
	);
	expect(generate).toHaveBeenCalledOnce();
	expect(search).not.toHaveBeenCalled();
	expect(reserve).not.toHaveBeenCalled();
});
it("searches once, attaches actual source URLs, and leaves original context untouched", async () => {
	const generate = vi
		.fn()
		.mockResolvedValueOnce('{"query":"施設 営業時間"}')
		.mockResolvedValueOnce('{"text":"営業は9時からです。","choices":["詳細"]}');
	const search = vi
		.fn()
		.mockResolvedValue([{ title: "公式", url: "https://example.com/hours", content: "9時から" }]);
	const reserve = vi.fn().mockResolvedValue(true);
	const answer = await answerWithSearch(input, { generate }, { search }, reserve, 0);
	expect(answer.text).toContain("https://example.com/hours");
	expect(answer.choices).toEqual(["詳細"]);
	expect(answer.text).not.toContain("choices");
	expect(answer.text).toContain("1970-01-01");
	expect(search).toHaveBeenCalledExactlyOnceWith("施設 営業時間");
	expect(reserve).toHaveBeenCalledOnce();
	expect(input.messages).toHaveLength(1);
});
it("does not call search when the budget is exhausted", async () => {
	const search = vi.fn();
	const generate = vi.fn().mockResolvedValue('{"query":"test"}');
	expect(
		(await answerWithSearch(input, { generate }, { search }, async () => false, 0)).text,
	).toContain("上限");
	expect(search).not.toHaveBeenCalled();
	expect(generate).toHaveBeenCalledOnce();
});
it("does not invent a current answer on search failure", async () => {
	const generate = vi.fn().mockResolvedValue('{"query":"test"}');
	const search = vi.fn().mockRejectedValue(new Error("secret"));
	const answer = await answerWithSearch(input, { generate }, { search }, async () => true, 0);
	expect(answer.text).toContain("検索に失敗");
	expect(answer.text).not.toContain("secret");
	expect(generate).toHaveBeenCalledOnce();
});
it("uses Basic search without auto-upgrades and rejects unsafe URLs", async () => {
	const fetcher = vi.fn().mockResolvedValue(
		Response.json({
			results: [
				{ title: "ok", url: "https://example.com", content: "x".repeat(2000) },
				{ title: "bad", url: "javascript:alert(1)", content: "bad" },
			],
		}),
	);
	const result = await createTavilyWebSearch("test-key", fetcher).search("query");
	expect(result).toHaveLength(1);
	expect(result[0]?.content).toHaveLength(1200);
	expect(JSON.parse(fetcher.mock.calls[0]?.[1].body)).toMatchObject({
		search_depth: "basic",
		auto_parameters: false,
		max_results: 5,
	});
});
it("never exposes provider error content", async () => {
	const fetcher = vi.fn().mockResolvedValue(new Response("private-key", { status: 401 }));
	await expect(createTavilyWebSearch("test", fetcher).search("query")).rejects.toThrow(
		"Web search failed",
	);
});
it("fits external evidence without dropping the latest request or mutating history", async () => {
	const generate = vi.fn().mockResolvedValueOnce('{"query":"test"}').mockResolvedValueOnce("回答");
	const search = vi
		.fn()
		.mockResolvedValue([
			{ title: "情報", url: "https://example.test/", content: "文".repeat(1000) },
		]);
	const messages = [{ role: "assistant" as const, content: "古".repeat(10000) }, ...input.messages];
	await answerWithSearch({ ...input, messages }, { generate }, { search }, async () => true, 0);
	const request = generate.mock.calls[1]?.[0];
	expect(new TextEncoder().encode(JSON.stringify(request)).length).toBeLessThanOrEqual(32000);
	expect(request.messages[0]).toEqual(input.messages[0]);
	expect(messages).toHaveLength(2);
});
it("prefers the quoted question and preceding answer over a second oversized source", async () => {
	const generate = vi.fn().mockResolvedValueOnce('{"query":"test"}').mockResolvedValueOnce("回答");
	const search = vi.fn().mockResolvedValue(
		[1, 2].map((i) => ({
			title: "情報",
			url: `https://example.test/${i}`,
			content: "文".repeat(5000),
		})),
	);
	const messages = [{ role: "assistant" as const, content: "説明".repeat(600) }, ...input.messages];
	const result = await answerWithSearch(
		{ ...input, messages },
		{ generate },
		{ search },
		async () => true,
		0,
	);
	expect(generate.mock.calls[1]?.[0].messages[0]).toEqual(messages[0]);
	expect(result.text).not.toContain("https://example.test/2");
});
it("rejects personal identifiers before reserving quota or contacting search", async () => {
	const reserve = vi.fn();
	const search = vi.fn();
	for (const query of [
		"test@example.test",
		"０９０－００００－００００",
		"架空町1丁目",
		"https://example.test/token",
	]) {
		const generate = vi.fn().mockResolvedValue(JSON.stringify({ query }));
		expect((await answerWithSearch(input, { generate }, { search }, reserve, 0)).text).toContain(
			"個人情報",
		);
	}
	expect(search).not.toHaveBeenCalled();
	expect(reserve).not.toHaveBeenCalled();
});

it.each([
	"架空店 450 円",
	"架空店 3万円",
	"架空ビル 1 月",
	"架空店 876円",
	"架空店 2024年2月",
	"家族の私的なメモ",
	"カード番号",
	"別の施設",
])("does not disclose non-candidate terms in a financial follow-up (%s)", async (query) => {
	const search = vi.fn();
	const reserve = vi.fn();
	const generate = vi
		.fn()
		.mockResolvedValueOnce(JSON.stringify({ query }))
		.mockResolvedValueOnce("手元での候補を示します。");
	const answer = await answerWithSearch(input, { generate }, { search }, reserve, 0, {
		latest: "どこから手を付けよう",
		previous: [],
		monthly: true,
		merchants: ["架空店"],
		priorAnswer: "・架空店　876円（1回）\n・カード番号　12円（1回）",
	});
	expect(search).not.toHaveBeenCalled();
	expect(reserve).not.toHaveBeenCalled();
	expect(answer.text).toContain("手元での候補");
	expect(answer.text).not.toContain("参考URL");
});
it("gives a tentative recommendation without claiming a source when advice search fails", async () => {
	const generate = vi
		.fn()
		.mockResolvedValueOnce('{"query":"架空駅 施設"}')
		.mockResolvedValueOnce("天候に左右されない案を優先します。");
	const search = vi.fn().mockRejectedValue(Error("private"));
	const answer = await answerWithSearch(input, { generate }, { search }, async () => true, 0, {
		latest: "どうしよう",
		previous: [],
		advice: true,
		priorAnswer: "架空駅の予定",
	});
	expect(answer.text).toContain("検索に失敗");
	expect(answer.text).toContain("天候に左右されない");
	expect(answer.text).not.toMatch(/参考URL|private/);
	expect(search).toHaveBeenCalledOnce();
});
it("retains local evidence if public retrieval fails and stops explicitly on overflow", async () => {
	for (const output of ["返却は水曜", "秘".repeat(12000)]) {
		const included = vi.fn();
		const generate = vi
			.fn()
			.mockResolvedValueOnce('{"query":"架空の館"}')
			.mockResolvedValueOnce("水曜までに返却");
		const search = vi.fn().mockRejectedValue(new Error("unavailable"));
		const answer = await answerWithSearch(
			input,
			{ generate },
			{ search },
			async () => true,
			0,
			{ latest: "開館日を調べて", previous: [] },
			undefined,
			{ reads: [{ name: "list_tasks", output }], included },
		);
		expect(JSON.stringify(generate.mock.calls[0])).not.toContain(output);
		expect(answer.text).toContain("検索に失敗");
		if (output.length < 100) {
			expect(included).toHaveBeenCalledOnce();
			expect(JSON.stringify(generate.mock.calls[1])).toContain(output);
		} else {
			expect(included).not.toHaveBeenCalled();
			expect(answer.text).toContain("判断できません");
			expect(generate).toHaveBeenCalledOnce();
		}
	}
});

it("keeps a quote and private evidence ahead of oversized history on empty results", async () => {
	const quote = { role: "user" as const, content: '{"quotedBotMessage":"返却の件"}' };
	const generate = vi
		.fn()
		.mockResolvedValueOnce('{"query":"架空の館"}')
		.mockResolvedValueOnce("水曜までに返却");
	await answerWithSearch(
		{
			...input,
			messages: [quote, { role: "user", content: "長".repeat(10000) }, ...input.messages],
		},
		{ generate },
		{ search: async () => [] },
		async () => true,
		0,
		{ latest: "調べて", previous: [] },
		undefined,
		{ reads: [{ name: "list_tasks", output: "荷".repeat(2000) }], included: vi.fn() },
	);
	expect(generate.mock.calls[1]?.[0].messages).toContainEqual(quote);
});

it("only considers eligible business names, never transaction IDs or private labels", async () => {
	const generate = vi
		.fn()
		.mockResolvedValueOnce('{"publicNames":true,"id":"m0"}')
		.mockResolvedValueOnce("参考");
	const search = vi.fn().mockResolvedValue([]);
	await answerWithSearch(input, { generate }, { search }, async () => true, 0, {
		latest: "分析",
		previous: [],
		monthly: true,
		merchants: ["家族の私的なメモ", "会員 123 456 789", "架空町1-2-3店", "架空2号店"],
	});
	expect(search).toHaveBeenCalledWith("架空2号店 公式 業種");
	expect(JSON.stringify(generate.mock.calls[0])).not.toMatch(/会員|架空町|メモ/);
});

it.each([
	"both",
	"quota",
	"failed",
	"reserveError",
	"analysisError",
	"duplicate",
	"unapproved",
	"private",
	"ambiguous",
])("validates each merchant before an independent comparison (%s)", async (variant) => {
	const second = variant === "duplicate" ? "m0" : "m1";
	const generate = vi
		.fn()
		.mockResolvedValueOnce(JSON.stringify({ id: "m0", second, publicNames: true }))
		.mockResolvedValue('{"source":0,"fact":"食品店"}');
	const search = vi.fn(async (query: string) => {
		if (variant === "failed" && query.startsWith("架空ビル")) throw Error("down");
		return [{ title: query.split(" ")[0] ?? "", url: "https://example.test", content: "食品店" }];
	});
	const reserve = vi
		.fn()
		.mockResolvedValueOnce(true)
		.mockResolvedValue(variant !== "quota");
	if (variant === "reserveError") reserve.mockRejectedValueOnce(Error("busy"));
	if (variant === "analysisError")
		generate
			.mockResolvedValueOnce('{"source":0,"fact":"食品店"}')
			.mockRejectedValueOnce(Error("busy"));
	const assess = vi.fn().mockReturnValue("verified");
	const other =
		variant === "private" ? "会員1234ビル" : variant === "ambiguous" ? "架空商店" : "架空ビル";
	await answerWithSearch(
		input,
		{ generate },
		{ search },
		reserve,
		0,
		{
			latest: "比較",
			previous: [],
			monthly: true,
			merchants: ["架空商店", other],
			compare: variant !== "unapproved",
		},
		undefined,
		{ reads: [], included: vi.fn(), assess },
	);
	if (["both", "quota", "failed", "reserveError", "analysisError"].includes(variant)) {
		expect(reserve).toHaveBeenCalledTimes(2);
		expect(search.mock.calls.flat()).toEqual(
			variant === "quota" || variant === "reserveError"
				? ["架空商店 公式 業種"]
				: ["架空商店 公式 業種", "架空ビル 公式 業種"],
		);
		expect(assess.mock.calls[0]?.[0]).toMatchObject({ subject: "架空商店", fact: "食品店" });
		expect(assess.mock.calls[0]?.[1]).toMatchObject(
			variant === "both"
				? { subject: "架空ビル", fact: "食品店" }
				: { unavailable: expect.any(String) },
		);
	} else {
		expect(search).not.toHaveBeenCalled();
		expect(reserve).not.toHaveBeenCalled();
	}
});

it.each(["私称の店", "秘密の店", "個人宅商店"])(
	"does not disclose a private name that contains a business suffix %s",
	async (name) => {
		const search = vi.fn();
		const generate = vi.fn().mockResolvedValue('{"publicNames":true,"id":"m0"}');
		await answerWithSearch(input, { generate }, { search }, async () => true, 0, {
			monthly: true,
			merchants: [name],
			previous: [],
			latest: "確認",
		});
		expect(search).not.toHaveBeenCalled();
		expect(JSON.stringify(generate.mock.calls)).not.toContain(name);
	},
);
it("reuses adequate evidence without spending a reservation or asking for a query", async () => {
	const generate = vi
		.fn()
		.mockResolvedValueOnce('{"covered":true}')
		.mockResolvedValueOnce("100円の余裕です。");
	const search = vi.fn();
	const reserve = vi.fn();
	const reply = await answerWithSearch(input, { generate }, { search }, reserve, 0, {
		previous: ["総額2,400円"],
		latest: "予算を2,500円に変えたら？",
	});
	expect(reply.text).toContain("100円");
	expect(search).not.toHaveBeenCalled();
	expect(reserve).not.toHaveBeenCalled();
});
it("requires the model to verify publicity during candidate selection", async () => {
	const search = vi.fn();
	const generate = vi.fn().mockResolvedValue('{"id":"m0"}');
	await answerWithSearch(input, { generate }, { search }, async () => true, 0, {
		monthly: true,
		merchants: ["家族の店"],
		previous: [],
		latest: "調べて",
	});
	expect(search).not.toHaveBeenCalled();
});

it.each(["needed", "ambiguous", "denied", "single", "covered"])(
	"rechecks ambiguous restrictions in the existing public query selection (%s)",
	async (mode) => {
		const generate = vi
			.fn()
			.mockResolvedValueOnce(
				JSON.stringify({
					query: "架空館 営業時間",
					id: "m0",
					publicNames: true,
					...(mode === "needed" || mode === "single" || mode === "covered"
						? { covered: mode === "covered", publicLookup: "necessary" }
						: {}),
				}),
			)
			.mockResolvedValue("回答");
		const search = vi.fn().mockResolvedValue([]);
		const reserve = vi.fn().mockResolvedValue(true);
		await answerWithSearch(input, { generate }, { search }, reserve, 0, {
			latest: "営業時間を知りたい",
			constraints: [mode === "denied" ? "外部に出さない" : "週末に行きたい"],
			previous: [],
			monthly: mode === "single" || mode === "covered",
			merchants: ["架空館"],
		});
		expect(JSON.stringify(generate.mock.calls[0])).toContain("constraints");
		expect(JSON.stringify(generate.mock.calls[0])).toContain("営業時間を知りたい");
		expect(search).toHaveBeenCalledTimes(Number(mode === "needed" || mode === "single"));
		expect(reserve).toHaveBeenCalledTimes(search.mock.calls.length);
		expect(JSON.stringify(search.mock.calls)).not.toContain("週末");
	},
);

it.each(["covered", "missing", "wrong", "new", "refresh", "fact"])(
	"requires a current need before another lookup in a researched thread (%s)",
	async (mode) => {
		const latest = "新しい展示もあるの？";
		const generate = vi
			.fn()
			.mockResolvedValueOnce(
				JSON.stringify({
					query: "架空美術館 展示",
					publicLookup: "necessary",
					covered: mode === "covered",
					gap: mode === "wrong" ? "new" : mode,
					basis: mode === "wrong" ? "別の展示" : "新しい展示",
				}),
			)
			.mockResolvedValue("展示の案内です。");
		const search = vi.fn().mockResolvedValue([]);
		const reserve = vi.fn().mockResolvedValue(true);
		await answerWithSearch(input, { generate }, { search }, reserve, 0, {
			checked: [],
			latest,
			previous: [],
		});
		expect(search).toHaveBeenCalledTimes(Number(["new", "refresh", "fact"].includes(mode)));
		expect(reserve).toHaveBeenCalledTimes(search.mock.calls.length);
	},
);

it("checks claims of a new public candidate against attributed answers without blocking new facts", async () => {
	const search = vi
		.fn()
		.mockResolvedValue([
			{ title: "海辺館", content: "午前中は休館", url: "https://example.test/hall" },
		]);
	const reserve = vi.fn().mockResolvedValue(true);
	const checked: string[] = [];
	for (const [subject, gap, expected] of [
		[" 海辺館 ", "", 1],
		["海辺館", "new", 1],
		["高原館", "new", 2],
		["海辺館", "fact", 3],
		["海辺館", "refresh", 4],
	] as const) {
		const generate = vi
			.fn()
			.mockResolvedValueOnce(JSON.stringify({ publicName: true, basis: "確認", gap }))
			.mockResolvedValue("午前中は休館です。");
		const local = {
			reads: [
				{
					name: "list_memories",
					output: JSON.stringify({ facts: [{ text: "海辺館と高原館が候補" }] }),
				},
			],
			included: vi.fn(),
		};
		const reply = await answerWithSearch(
			input,
			{ generate },
			{ search },
			reserve,
			0,
			{ previous: [], latest: "確認して", checked: checked.length ? checked : undefined, subject },
			undefined,
			local,
		);
		expect(search).toHaveBeenCalledTimes(expected);
		expect(reserve).toHaveBeenCalledTimes(expected);
		if (!checked.length) {
			expect(reply.text).toContain("調査対象：海辺館\n");
			checked.push(`本文の引用\n調査対象：高原館\n参考URL:\n${reply.text}`);
		}
		if (subject === "海辺館" && gap === "new") {
			expect(reply.text).toBe("午前中は休館です。");
			expect(JSON.stringify(generate.mock.calls.at(-1))).toContain("previousAnswers");
		}
	}
});

it.each([
	"explicit",
	"unstated",
	"private",
	"denied",
	"prohibit",
	"external",
	"rejected",
	"blind",
] as const)(
	"checks an event name against the actual request and restrictions (%s)",
	async (variant) => {
		const subject = "風景展";
		const latest =
			variant === "unstated"
				? "展示の開場は？"
				: variant === "denied"
					? "風景展は検索禁止"
					: variant === "prohibit"
						? "風景展は外部検索しないで"
						: variant === "external"
							? "風景展を外部検索して"
							: "風景展の開場は？";
		const facts = variant === "private" ? [{ text: "風景展は秘密の私称" }] : [];
		const generate = vi
			.fn()
			.mockResolvedValueOnce(variant === "rejected" ? "{}" : '{"publicName":true}')
			.mockResolvedValue("10時です");
		const search = vi.fn().mockResolvedValue([
			{ title: "案内", url: "https://example.test/empty", content: "  " },
			{ title: "現行の公式要項", url: "https://example.test/terms", content: "10時開場" },
		]);
		const reserve = vi.fn().mockResolvedValue(true);
		const reply = await answerWithSearch(
			input,
			{ generate },
			{ search },
			reserve,
			0,
			{ latest, previous: [], subject },
			undefined,
			{
				reads:
					variant === "blind" ? [] : [{ name: "list_memories", output: JSON.stringify({ facts }) }],
				included: vi.fn(),
			},
		);
		const allowed = variant === "explicit" || variant === "external";
		expect(search).toHaveBeenCalledTimes(Number(allowed));
		expect(reserve).toHaveBeenCalledTimes(search.mock.calls.length);
		if (allowed) {
			expect(search).toHaveBeenCalledWith("風景展 公式 営業時間 休館日 料金");
			expect(reply.text).toContain("https://example.test/terms");
			expect(reply.text).not.toContain("/empty");
		}
	},
);

it.each([
	"covered",
	"new",
	"unsupported",
	"misattributed",
	"punctuation",
	"oneLetter",
	"shortBasis",
	"metadata",
	"missing",
	"refresh",
	"other",
] as const)(
	"grounds a repeated public lookup under review in the delivered answer (%s)",
	async (variant) => {
		const prior = "市民館は午前中に開きます。";
		const subject = variant === "other" ? "市民会館" : "市民館";
		const repeat = variant === "refresh";
		const latest = repeat ? "今の時刻表も見て" : "入場料は？";
		const quotes: Record<string, string | undefined> = {
			unsupported: undefined,
			misattributed: "別館は午後です",
			metadata: "検索時点",
			oneLetter: "は",
		};
		const result = {
			publicName: true,
			publicLookup: "necessary",
			gap: variant === "new" || variant === "other" ? "new" : repeat ? "refresh" : "fact",
			basis: variant === "punctuation" ? "？" : variant === "shortBasis" ? "は" : latest,
			covered: variant === "covered",
			prior: Object.hasOwn(quotes, variant) ? quotes[variant] : prior,
		};
		const generate = vi
			.fn()
			.mockResolvedValueOnce(JSON.stringify(result))
			.mockResolvedValue("調べた範囲でご案内します。");
		const search = vi
			.fn()
			.mockResolvedValue([
				{ title: "市民館", content: "入場無料", url: "https://example.test/hall" },
			]);
		const reserve = vi.fn().mockResolvedValue(true);
		await answerWithSearch(
			input,
			{ generate },
			{ search },
			reserve,
			0,
			{
				latest,
				previous: [],
				subject,
				constraints: [latest],
				checked: [
					`${prior}\n\n検索時点: 2031-03-15\n調査対象：市民館\n参考URL:\nhttps://example.test/hall`,
					"別館は午後です\n調査対象：別館\n参考URL:\nhttps://example.test/annex",
				],
			},
			undefined,
			{
				reads: [
					{
						name: "list_memories",
						output: JSON.stringify({ facts: [{ text: "市民館と市民会館が候補" }] }),
					},
				],
				included: vi.fn(),
			},
		);
		const policy = generate.mock.calls[0]?.[0].system;
		expect(policy).toContain("原文の引用は照合用のbasisとpriorだけ");
		expect(policy).not.toContain("検索語や原文は出力しない");
		const expected = Number(["missing", "refresh", "other"].includes(variant));
		expect(reserve).toHaveBeenCalledTimes(expected);
		expect(search).toHaveBeenCalledTimes(expected);
		if (expected) expect(search).toHaveBeenCalledWith(`${subject} 公式 営業時間 休館日 料金`);
		else if (variant !== "punctuation")
			expect(JSON.stringify(generate.mock.calls.at(-1))).toContain("previousAnswers");
	},
);

it("keeps a short request for a new forecast distinct from a repeat facility lookup", async () => {
	const generate = vi
		.fn()
		.mockResolvedValueOnce(JSON.stringify({ query: "forecast", basis: "雨", gap: "fact" }))
		.mockResolvedValue("雨の予報です。");
	const search = vi
		.fn()
		.mockResolvedValue([
			{ title: "気象情報", url: "https://example.test/weather", content: "雨の予報" },
		]);
	await answerWithSearch(input, { generate }, { search }, async () => true, 0, {
		checked: [],
		latest: "雨？",
		previous: [],
		forecast: true,
	});
	expect(search).toHaveBeenCalledWith("forecast");
});
