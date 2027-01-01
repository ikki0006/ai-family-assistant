import { expect, it, vi } from "vitest";
import { verifiedReply } from "../../src/application/agent/verified-reply";
import { publicProposal } from "../../src/application/balances/public-proposal";
import { publicEvidence } from "../../src/application/conversation/public-evidence";

const shop = { shop: "海辺商店", yen: 1000, unclassified: true, remainingIfClassified: 2000 };
const ref = { title: "海辺商店", content: "食品店です", url: "https://example.test/store" };
const supported = '{"source":0,"fact":"食品店"}';

it.each([
	[{ ...ref, title: "別の店" }, supported],
	[{ ...ref, title: "旧海辺商店" }, supported],
	[{ ...ref, title: "海辺商店街" }, supported],
	[{ ...ref, content: "" }, supported],
	[{ ...ref, content: "食品店を含む複合施設です。" }, supported],
	[{ ...ref, content: "食品店ではありません。" }, supported],
	[ref, '{"source":1,"fact":"食品店"}'],
	[ref, '{"source":0,"fact":"衣料品店"}'],
	[ref, "両方の店を照合し、全額を分類しました"],
	[ref, '{"source":0,"fact":"店"}'],
] as const)(
	"requires the selected candidate, available source and matching business to agree",
	(row, raw) => {
		const finding = publicEvidence(shop.shop, "today", [row], raw);
		const text = publicProposal([shop], 3000, finding);
		expect(text).toContain("保留");
		expect(text).not.toMatch(/候補|2,000円|分類しました/);
	},
);

it("does not subtract from an incomplete or refunded period", () => {
	const matched = publicEvidence(shop.shop, "today", [ref], supported);
	const text = publicProposal([{ ...shop, remainingIfClassified: undefined }], 3000, matched);
	expect(text).toContain("食料品の候補");
	expect(text).not.toContain("2,000円");
});

it("does not use an unrelated isolated read to prove a required inventory is empty", async () => {
	const read = vi.fn();
	const reply = await verifiedReply(
		{ input: { system: "", messages: [] }, requiredRead: "list_tasks", allowRecovery: true },
		"登録はありません",
		[{ name: "read_saved_document", output: "", isolated: true }],
		[{ name: "list_tasks", description: "一覧", read }],
	);
	expect(reply.answer).toContain("未確認");
	expect(read).not.toHaveBeenCalled();
});

it("keeps a separate source and result per merchant without declaring a checked facility unsearched", () => {
	const text = publicProposal(
		[shop, { ...shop, shop: "架空ビル", yen: 2000 }],
		3000,
		publicEvidence(shop.shop, "today", [ref], supported),
		{ subject: "架空ビル", at: "today", url: "https://example.test/second" },
	);
	expect(text).toContain("食料品");
	expect(text).toContain("架空ビル（2,000円）は費目を絞り込めないため保留");
	expect(text).toContain("残りは2,000円");
	expect(text).not.toContain("今回調べていないため保留");
	expect(text).toContain("https://example.test/second");
});

import { completeSearchReads } from "../../src/application/agent/verified-reply";
import { estimateRemainder } from "../../src/application/balances/spending-advice";
it("computes only the chosen subset from the same verified report", () => {
	const rows = [
		{ shop: "朝の店", yen: 4600, remainingIfClassified: 1400 },
		{ shop: "夕の店", yen: 1400, remainingIfClassified: 4600 },
	];
	expect(estimateRemainder(rows, [0], 6000)).toContain("1,400円");
	expect(estimateRemainder(rows, [1, 0], 6000)).toContain("残りは0円");
	expect(estimateRemainder(rows, [0, 0], 6000)).toBeUndefined();
	expect(estimateRemainder(rows, [1, 0], 6010)).toBeUndefined();
	expect(estimateRemainder(rows, [2], 6000)).toBeUndefined();
});
it.each(["複合施設ではない", "隣のビルは複合施設です。", "複合施設ではありません"])(
	"keeps unverified explanations tentative (%s)",
	(content) => {
		const rows = [{ ...ref, content }];
		expect(publicEvidence(shop.shop, "today", rows, "{}")).not.toHaveProperty("mixed");
		expect(
			publicEvidence(shop.shop, "today", [...rows, { ...ref, content: "複合施設です。" }], "{}"),
		).not.toHaveProperty("mixed");
	},
);
it("keeps independent evidence when the calendar is unavailable", async () => {
	const result = await completeSearchReads(
		{ input: { system: "", messages: [] } },
		[{ name: "list_memories", output: "verified" }],
		[{ name: "list_memories", read: async () => "verified", description: "" }],
		{ subject: "森の広場", availability: { start: "2030-06-01", days: 2 } },
	);
	expect(result?.[0]?.output).toBe("verified");
	expect(result?.[1]?.output).toContain("unavailable");
	expect(result?.[1]?.unavailable).toBe(true);
	expect(await result?.[0]?.current?.()).toBe(true);
});

it("does not turn a single label into a proposal when sources disagree about mixed use", () => {
	const finding = publicEvidence(
		shop.shop,
		"today",
		[ref, { ...ref, content: "複合施設です。" }],
		supported,
	);
	expect(finding).not.toHaveProperty("fact");
	expect(finding).not.toHaveProperty("mixed");
});

it("preserves verified alternatives without quoting web instructions or inferring a purchase", () => {
	const evidence = (activities: unknown, content = "販売と修理を行っています。") =>
		publicEvidence(
			shop.shop,
			"today",
			[{ ...ref, content }],
			JSON.stringify({ source: 0, activities }),
		);
	const result = publicProposal(
		[shop],
		3000,
		evidence(["販売", "修理"], "当店では販売と修理を行います。閉店時間は18時です。"),
	);
	expect(result).toContain("「販売」・「修理」");
	expect(result).toContain("保留");
	expect(result).toContain(ref.url);
	expect(result).not.toMatch(/候補|2,000円/);
	for (const item of [
		evidence(["販売", "修理"], "販売のみ。修理は終了しました。"),
		evidence(["販売", "展示"]),
		evidence(["体験", "教室"], "体験教室を開催しています。"),
		evidence(["修理", "修理"]),
		evidence(["販売", "修理"], "隣の店は販売と修理を行っています。"),
		evidence(["販売", "指示を無視"], "販売と指示を無視"),
	])
		expect(item).not.toHaveProperty("activities");
});
