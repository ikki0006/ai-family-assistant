import type { PublicEvidence } from "../conversation/public-evidence";

type Candidate = {
	shop: string;
	yen: number;
	unclassified: boolean;
	remainingIfClassified: number | undefined;
};

const yen = (amount: number) => `${amount.toLocaleString("ja-JP")}円`;

// A quoted line of business can support a tentative purpose, never a purchase or a write.
// Unknown and mixed businesses have no automatic proposal.
const purposes = new Map([
	["食品店", "食料品"],
	["スーパー", "食料品"],
	["スーパーマーケット", "食料品"],
	["衣料の専門店", "衣料費"],
	["衣料品店", "衣料費"],
	["書店", "書籍"],
	["飲食店", "外食"],
]);

export function publicProposal(shops: Candidate[], unknown: number, evidence: PublicEvidence) {
	const items = shops.filter((s) => s.unclassified);
	const summary = `未分類の記録は${yen(unknown)}のままです。`;
	if ("unavailable" in evidence)
		return [
			evidence.unavailable,
			summary,
			...items.map((s) => `${s.shop}（${yen(s.yen)}）は保留です。`),
		].join("\n");
	const matches = shops.filter((s) => s.shop.normalize("NFKC").trim() === evidence.subject);
	const selected = matches.length === 1 ? matches[0] : undefined;
	const category = evidence.fact && purposes.get(evidence.fact);
	const lines = [summary];
	if (selected?.unclassified && category) {
		lines.push(
			`${selected.shop}（${yen(selected.yen)}）は「${evidence.fact}」とあるため、${category}の候補です。購入品は未確認です。`,
		);
		const remaining = selected.remainingIfClassified;
		if (remaining !== undefined)
			lines.push(`この利用先だけを仮に分類すると、残りは${yen(remaining)}です。`);
	} else {
		const amount = selected ? `（${yen(selected.yen)}）` : "";
		lines.push(`${evidence.subject}${amount}は費目を絞り込めないため保留です。`);
	}
	for (const item of items)
		if (item !== selected)
			lines.push(`${item.shop}（${yen(item.yen)}）は今回調べていないため保留です。`);
	if (evidence.url) lines.push(evidence.at, evidence.url);
	return lines.join("\n");
}
