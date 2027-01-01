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

export function publicProposal(shops: Candidate[], unknown: number, ...findings: PublicEvidence[]) {
	const lines = [`未分類の記録は${yen(unknown)}のままです。`];
	const pending = new Set(shops.filter((s) => s.unclassified));
	for (const evidence of findings) {
		if ("unavailable" in evidence) {
			lines.push(evidence.unavailable);
			for (const item of pending)
				if (item.shop.normalize("NFKC").trim() === evidence.subject) pending.delete(item);
			continue;
		}
		appendFinding(evidence, shops, pending, lines);
	}
	for (const item of pending)
		lines.push(`${item.shop}（${yen(item.yen)}）は今回調べていないため保留です。`);
	return lines.join("\n");
}

function appendFinding(
	evidence: Extract<PublicEvidence, { subject: string }>,
	shops: Candidate[],
	pending: Set<Candidate>,
	lines: string[],
) {
	const matches = shops.filter((s) => s.shop.normalize("NFKC").trim() === evidence.subject);
	const selected = matches.length === 1 ? matches[0] : undefined;
	const category = evidence.fact && purposes.get(evidence.fact);
	if (selected) pending.delete(selected);
	const amount = selected ? `（${yen(selected.yen)}）` : "";
	if (evidence.activities) {
		const options = evidence.activities.map((a) => `「${a}」`).join("・");
		lines.push(
			`${evidence.subject}${amount}の案内には${options}があります。明細だけではどれを利用したか特定できないため、費目は保留です。`,
		);
	} else if (selected?.unclassified && category) {
		lines.push(
			`${selected.shop}（${yen(selected.yen)}）は「${evidence.fact}」とあるため、${category}の候補です。購入品は未確認です。`,
		);
		if (selected.remainingIfClassified !== undefined)
			lines.push(
				`この利用先だけを仮に分類すると、残りは${yen(selected.remainingIfClassified)}です。`,
			);
	} else {
		const reason = evidence.mixed
			? "複合施設で、どの店舗で何を買ったか特定できない"
			: "費目を絞り込めない";
		lines.push(`${evidence.subject}${amount}は${reason}ため保留です。`);
	}
	if (evidence.url) lines.push(evidence.at, evidence.url);
}
