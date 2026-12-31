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
