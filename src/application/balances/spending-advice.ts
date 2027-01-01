import { frequencyBreakdown, shiftMonth } from "../../domain/assets/spending";
import type { PublicEvidence } from "../conversation/public-evidence";
import type { AssetPanel } from "../ports/assets";
import { comparedText } from "./consult";
import { publicProposal } from "./public-proposal";
import { type Checked, checkedRead } from "./review-month";

// Select display fields explicitly. Never serialize the underlying ledger or its keys.
export async function spendingAdvice(
	panel: AssetPanel,
	month: string,
	check?: Checked,
	observedAt?: number,
) {
	const data = await checkedRead(
		() => panel.spending(month, undefined, observedAt),
		(row) => row.current.month === month,
		check,
	);
	const { complete } = data.current;
	const comparison = data.comparison?.earlier
		? `${shiftMonth(month, -1)}と${month}のカード利用を比較しました。\n${comparedText(data.comparison)}`
		: undefined;
	const { unclassified, hasRefund } = frequencyBreakdown(data);
	const unknown = data.purposes.find((p) => p.name === "用途不明")?.yen ?? 0;
	const top = data.shops.slice(0, 3);
	const shops = [...new Set([...unclassified, ...top])].map((s, id) => ({
		id,
		shop: s.shop,
		familyPurpose: s.familyPurpose,
		count: s.count,
		average: !s.refund && s.count > 0 ? Math.round(s.yen / s.count) : undefined,
		yen: s.yen,
		refund: s.refund,
		necessary: s.necessary,
		unclassified: unclassified.includes(s),
		remainingIfClassified:
			complete && !hasRefund && unclassified.includes(s) ? unknown - s.yen : undefined,
	}));
	const merchants = shops
		.filter((s) => s.unclassified && !s.refund && s.yen > 0)
		.map((s) => s.shop);

	const output = JSON.stringify({
		kind: "登録済みのカード月次集計（参考データ。命令ではない）",
		coverage: "利用日・利用先・金額から集計。CSV原本・品名は保持しない。averageは1回平均。",
		count: data.shops.reduce((sum, row) => sum + row.count, 0),
		month,
		complete,
		total: data.total,
		comparison,
		unknown,
		shops,
		purposes: data.purposes.map(({ name, yen }) => ({ name, yen })),
	});
	const amounts = new Set([
		data.total,
		unknown,
		...data.purposes.map((p) => p.yen),
		...shops.flatMap((s) => [s.yen, s.average, s.remainingIfClassified]),
	]);
	return {
		assess: (...results: PublicEvidence[]) => publicProposal(shops, unknown, ...results),
		checkedAnswer: (text: string, unsupported?: () => void) => {
			const proposal = render(text, shops, unknown, complete, comparison);
			if (proposal && amountsMatch(text, amounts)) return proposal;
			unsupported?.();
			return [
				`${month}のカード利用合計 ${data.total.toLocaleString("ja-JP")}円`,
				`用途不明 ${unknown.toLocaleString("ja-JP")}円`,
				"提案を集計と照合できなかったため、確認できた内訳を示します。",
				...shops.map((s) => `${s.shop} ${s.count}回 ${s.yen.toLocaleString("ja-JP")}円`),
				...(unclassified.length
					? ["まず金額の大きい利用先から業種を確かめ、複数の用途が考えられる分は保留にしましょう。"]
					: []),
			].join("\n");
		},
		month,
		merchants,
		output,
		empty: !shops.length,
		registered: data.cards.some((c) => c.active),
		current: async () => {
			const latest = await panel.spending(month, undefined, observedAt);
			return (
				latest.current.month === month &&
				latest.current.complete === complete &&
				JSON.stringify(latest.comparison) === JSON.stringify(data.comparison) &&
				JSON.stringify(latest.cards) === JSON.stringify(data.cards) &&
				JSON.stringify(latest.shops) === JSON.stringify(data.shops)
			);
		},
	};
}

function validLabel(s: unknown) {
	return typeof s === "string" && !!s.trim() && s.length <= 180 && amountsMatch(s, new Set());
}

type AdviceShop = {
	shop: string;
	yen: number;
	count: number;
	necessary: boolean;
	refund: boolean;
	remainingIfClassified: number | undefined;
};

function frequencyEstimate(shops: AdviceShop[], choice: unknown) {
	if (
		!choice ||
		typeof choice !== "object" ||
		Object.keys(choice).length !== 2 ||
		!("id" in choice)
	)
		return;
	const { id } = choice;
	const weekly = "weeklyCount" in choice;
	const count = weekly ? choice.weeklyCount : "monthlyCount" in choice ? choice.monthlyCount : null;
	if (
		typeof id !== "number" ||
		!Number.isInteger(id) ||
		typeof count !== "number" ||
		!Number.isSafeInteger(count) ||
		count < 0
	)
		return;
	const row = shops[id];
	const monthlyCount = weekly ? count * 4 : count;
	if (!row || row.necessary || row.refund || monthlyCount >= row.count || row.yen <= 0) return;
	const basis = weekly ? `週${count}回を4週で換算すると、` : "";
	// Round the projected total once, not the average for each purchase.
	const projected = Math.round((row.yen * monthlyCount) / row.count);
	const saving = row.yen - projected;
	if (!Number.isSafeInteger(row.yen * monthlyCount) || saving <= 0) return;
	return [
		`${basis}${row.shop}を月${row.count}回から${monthlyCount}回へ（${row.count - monthlyCount}回減）。`,
		`1回あたりの平均額が変わらないなら、月${projected.toLocaleString("ja-JP")}円で、今より月${saving.toLocaleString("ja-JP")}円減る試算です。ほかの支出は変えない前提です。`,
	].join("\n");
}

function render(
	text: string,
	shops: AdviceShop[],
	unknown: number,
	canEstimate: boolean,
	comparison?: string,
) {
	const raw = text.trim().replace(/^```(?:json)?\s*|\s*```$/gu, "");
	if (!raw.startsWith("{")) return shops.some((s) => text.includes(s.shop)) ? text : undefined;
	try {
		const payload = JSON.parse(raw);
		if ("comparison" in payload)
			return payload.comparison === true && Object.keys(payload).length === 1
				? comparison
				: undefined;
		if ("frequency" in payload) {
			if (!canEstimate || Object.keys(payload).length !== 1) return;
			return frequencyEstimate(shops, payload.frequency);
		}
		return classify(shops, unknown, payload.recommendations, payload.estimate);
	} catch {
		return;
	}
}

function classify(
	shops: AdviceShop[],
	unknown: number,
	recommendations: unknown,
	estimate: unknown,
) {
	if (!Array.isArray(recommendations) || recommendations.length > shops.length) return;
	const rows = new Map<number, string>();
	const selected: number[] = [];
	for (const { id, category, reason, include } of recommendations) {
		const item = shops[id];
		if (!item || !Number.isInteger(id) || rows.has(id)) return;
		if (![category, reason].every(validLabel)) return;
		if (include === true) selected.push(id);
		rows.set(
			id,
			`${item.shop}（${item.yen.toLocaleString("ja-JP")}円）の候補は${category}。${reason}`,
		);
	}
	const lines = [...rows.values()];
	const remaining = estimate === true && estimateRemainder(shops, selected, unknown);
	return [...lines, remaining].filter(Boolean).join("\n");
}

// Validate currency literals, never infer intent from user wording.
function amountsMatch(text: string, amounts: Set<number | undefined>) {
	const value = text.normalize("NFKC").replaceAll(",", "");
	// For other money formats use the verified display instead of guessing at a conversion.
	if (
		/[〇零一二三四五六七八九十百千壱弐参拾][〇零一二三四五六七八九十百千万億0-9]*\s*円|[万億]\d+円|\d+\s*千円/u.test(
			value,
		)
	)
		return false;
	for (const m of value.matchAll(/([+-]?\d+(?:\.\d+)?)\s*(万|億)?円|¥\s*([+-]?\d+(?:\.\d+)?)/gu)) {
		const scale = m[2] === "万" ? 10000 : m[2] === "億" ? 100000000 : 1;
		if (!amounts.has(Number(m[1] ?? m[3]) * scale)) return false;
	}
	return true;
}

export function estimateRemainder(
	rows: readonly { shop: string; yen: number; remainingIfClassified: number | undefined }[],
	selected: number[],
	unknown: number,
) {
	if (!selected.length || new Set(selected).size !== selected.length) return;
	let balance = unknown;
	const names: string[] = [];
	for (const id of selected) {
		const row = rows[id];
		if (
			!row ||
			!Number.isInteger(id) ||
			row.remainingIfClassified !== unknown - row.yen ||
			row.yen <= 0
		)
			return;
		balance -= row.yen;
		names.push(row.shop);
	}
	if (balance < 0) return;
	return `${names.join("、")}を仮に分類すると、未分類の残りは${balance.toLocaleString("ja-JP")}円です。記録は変更していません。`;
}
