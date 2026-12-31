export type Purchase = {
	key: string;
	day: string;
	shop: string;
	yen: number;
	necessary?: boolean | undefined;
};
export type Spending = {
	cardId?: string | undefined;
	month: string;
	version: number;
	source: string;
	complete: boolean;
	entries: Purchase[];
};
export function cardName(source: string) {
	return /^paypay(?:カード|card)?$/i.test(source.normalize("NFKC").trim().replaceAll(" ", ""))
		? "PayPayカード"
		: source;
}
export function shiftMonth(month: string, by: number) {
	return new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)) - 1 + by, 1))
		.toISOString()
		.slice(0, 7);
}
export type SpendingSummary = Pick<Spending, "month" | "source" | "complete" | "cardId"> & {
	totals: { shop: string; count: number; yen: number; refund: number; necessary?: number }[];
};
export type PurposeRule = { target: string; from: string; through: string; label: string };
export function merchantKey(shop: string) {
	return shop.normalize("NFKC").trim().toLowerCase();
}
type Statement = Spending | SpendingSummary;
type Merchant = { count: number; yen: number; refund: boolean; necessary: boolean };
function add(shops: Map<string, Merchant>, shop: string, next: Merchant) {
	const value = shops.get(shop);
	if (!value) return shops.set(shop, next);
	value.count += next.count;
	value.yen += next.yen;
	value.refund ||= next.refund;
	value.necessary ||= next.necessary;
}
function grouped(periods: Statement[], rules: PurposeRule[]) {
	const decisions = new Map<string, string>();
	const day = periods[0] ? `${periods[0].month}-01` : "";
	for (const r of rules) {
		if (r.from <= day && day <= r.through && !decisions.has(r.target))
			decisions.set(r.target, r.label);
	}
	const shops = new Map<string, Merchant>();
	for (const period of periods) {
		if ("totals" in period) {
			for (const { shop, count, yen, refund, necessary } of period.totals)
				add(shops, shop, { count, yen, refund: !!refund, necessary: !!necessary });
		} else {
			for (const { shop, yen, necessary } of period.entries)
				add(shops, shop, { count: Number(yen > 0), yen, refund: yen < 0, necessary: !!necessary });
		}
	}
	return { total: [...shops.values()].reduce((sum, s) => sum + s.yen, 0), shops, decisions };
}
// Keep an emptied, unconfirmed version for editing and replay protection.
// An explicitly confirmed zero remains a real month in comparisons.
export function isStatement(s: Statement) {
	return s.complete || ("entries" in s ? s.entries.length > 0 : s.totals.length > 0);
}
export function statementId(s: Statement) {
	return s.cardId ?? cardName(s.source);
}
function cardTotals(s: Statement, rules: PurposeRule[]) {
	const stats = grouped([s], rules);
	return {
		cardId: s.cardId,
		active: isStatement(s),
		source: s.source,
		complete: s.complete,
		version: "version" in s ? s.version : undefined,
		total: stats.total,
		purposes: Array.from(categoryTotals(stats), ([name, yen]) => ({ name, yen })),
	};
}
// CSV stays local. Only estimate when the merchant gives a useful signal.
const categories: [RegExp, string][] = [
	[
		/カフェ|コーヒー|スターバックス|ドトール|レストラン|マクドナルド|すき家|吉野家|サイゼリヤ|寿司|ラーメン|居酒屋/,
		"外食",
	],
	[/スーパー|食料品|八百屋|まいばすけっと|西友|成城石井/, "食料品"],
	[/セブン[・ー -]?イレブン|ローソン|ファミリーマート|ファミマ/, "コンビニ"],
	[/鉄道|タクシー|新幹線|モバイルsuica|pasmo|えきねっと|高速道路|駐車場|ガソリン|eneos/i, "交通"],
	[/クリニック|医院|病院|調剤薬局|歯科/, "医療"],
	[/保育園|幼稚園|学習塾|ベビー用品|学童/, "教育・育児"],
	[/電力|水道局|都市ガス|東京ガス/, "水道光熱"],
	[/携帯電話|ドコモ料金|ソフトバンク利用料|楽天モバイル/, "通信"],
	[/映画館|シネマ|netflix|spotify/i, "娯楽"],
];
function purpose(shop: string) {
	const label = shop.normalize("NFKC");
	return categories.find(([pattern]) => pattern.test(label))?.[1] ?? "用途不明";
}
function categoryTotals({ shops, decisions }: ReturnType<typeof grouped>) {
	const totals = new Map<string, number>();
	for (const [shop, { yen }] of shops) {
		const name = decisions.get(merchantKey(shop)) ?? purpose(shop);
		totals.set(name, (totals.get(name) ?? 0) + yen);
	}
	return totals;
}
function byPurpose(current: ReturnType<typeof grouped>, past: ReturnType<typeof grouped>[]) {
	const prior = past.map(categoryTotals);
	return Array.from(categoryTotals(current), ([name, yen]) => ({
		name,
		yen,
		average:
			prior.length === 3
				? Math.round(prior.reduce((sum, p) => sum + (p.get(name) ?? 0), 0) / 3)
				: null,
	})).sort((a, b) => b.yen - a.yen);
}
function reasonFor(increase: number, repeated: boolean, moreOften: boolean) {
	if (increase < 300) return null;
	if (repeated) return "毎月同額だった支出の増加";
	if (moreOften) return "金額と回数が増えた利用先";
	return increase >= 3000 ? "支出額の大きな増加" : null;
}
function rising(current: number, last = 0, prior = 0) {
	return prior > 0 && last > prior && current > last;
}
function approvedPurpose(decisions: Map<string, string>, shop: string) {
	const familyPurpose = decisions.get(merchantKey(shop));
	return { purpose: familyPurpose ?? purpose(shop), familyPurpose };
}
function compare(current: ReturnType<typeof grouped>, past: ReturnType<typeof grouped>[]) {
	return [...current.shops]
		.map(([shop, item]) => {
			const history = past.map((p) => p.shops.get(shop));
			const sum = history.reduce((n, s) => n + (s?.yen ?? 0), 0);
			const times = history.reduce((n, s) => n + (s?.count ?? 0), 0);
			const delta = history.length === 3 ? item.yen * 3 - sum : 0;
			const clean = !item.refund && !history.some((s) => s?.refund);
			const repeated =
				history.length === 3 &&
				history.every((s) => s?.count === 1 && s.yen === history[0]?.yen) &&
				item.count === 1;
			const increase = delta / 3;
			const reason = reasonFor(increase, repeated, item.count * 3 > times && times > 0);
			const sustained = rising(item.yen, history[0]?.yen, history[1]?.yen);
			const candidate = clean && !!reason && !item.necessary && !history.some((s) => s?.necessary);
			const recurring = clean && repeated && history[0]?.yen === item.yen;
			return {
				shop,
				...item,
				...approvedPurpose(current.decisions, shop),
				previous: past.length ? (history[0]?.yen ?? 0) : null,
				candidate,
				sustained,
				reason,
				recurring,
				delta,
				average: history.length === 3 ? Math.round(sum / 3) : null,
				frequency: history.length === 3 ? times / 3 : null,
			};
		})
		.sort((a, b) => b.yen - a.yen);
}
export function spendingView<T extends Spending | SpendingSummary>(
	rows: T[],
	month: string,
	today: string,
	rules: PurposeRule[] = [],
) {
	const editable = rows.filter((s) => s.month === month);
	const selected = editable.filter(isStatement);
	// A combined statement is a read-only view. Never return merged ledger rows as an editable card.
	const current = (editable.length === 1 ? editable[0] : undefined) ?? {
		month,
		cardId: undefined,
		version: 0,
		source: selected.length ? `登録カード${selected.length}枚` : "",
		complete: selected.length > 0 && selected.every((s) => s.complete),
		entries: [],
	};
	const stats = grouped(selected, rules);
	const past: ReturnType<typeof grouped>[] = [];
	if (current.complete && month < today) {
		const scope = new Set(selected.map(statementId));
		for (let i = 1; i <= 3; i++) {
			const old = rows.filter((r) => r.month === shiftMonth(month, -i) && isStatement(r));
			if (
				old.length !== selected.length ||
				!old.every((s) => s.complete && scope.has(statementId(s)))
			)
				break;
			past.push(grouped(old, rules));
		}
	}
	const shops = compare(stats, past);
	const differences = shops
		.flatMap((row) => {
			const prior = past[0]?.shops.get(row.shop);
			if (!prior || prior.refund || row.refund || !prior.count || !row.count) return [];
			return [
				{
					shop: row.shop,
					delta: row.yen - prior.yen,
					previous: prior.count,
					current: row.count,
					unit: Math.round(row.yen / row.count),
					oldUnit: Math.round(prior.yen / prior.count),
				},
			];
		})
		.filter((r) => r.delta !== 0)
		.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
	const suggestion =
		shops
			.filter((s) => s.candidate)
			.sort((a, b) => Number(b.sustained) - Number(a.sustained) || b.delta - a.delta)[0] ?? null;
	return {
		current,
		cards: editable.map((s) => cardTotals(s, rules)),
		total: stats.total,
		previous: past[0]?.total ?? null,
		differences,
		periods: past.length,
		average: past.length === 3 ? Math.round(past.reduce((n, r) => n + r.total, 0) / 3) : null,
		shops,
		purposes: byPurpose(stats, past),
		suggestion,
	};
}
// Reuse the monthly totals. A refund changes the net amount at its merchant,
// so keep the whole merchant separate from the frequency comparison.
export function frequencyBreakdown({ shops }: Pick<ReturnType<typeof spendingView>, "shops">) {
	const repeated = shops.filter((s) => !s.refund && s.count > 1);
	const single = shops.filter((s) => !s.refund && s.count === 1);
	const refunded = shops.filter((s) => s.refund);
	const sum = (group: typeof shops) => group.reduce((n, s) => n + s.yen, 0);
	const focus = shops.find((s) => !s.refund && !s.necessary && s.yen > 0);
	return {
		repeated: sum(repeated),
		single: sum(single),
		refunded: sum(refunded),
		hasRefund: refunded.length > 0,
		focus,
		unclassified: shops
			.filter((s) => !s.refund && s.yen > 0 && s.purpose === "用途不明")
			.slice(0, 3),
	};
}

export function validSpending(s: Spending, today: string) {
	return (
		s.month <= today.slice(0, 7) &&
		(!s.complete || s.month < today.slice(0, 7)) &&
		new Set(s.entries.map((r) => r.key)).size === s.entries.length &&
		s.entries.every((r) => r.day.slice(0, 7) === s.month && r.day <= today)
	);
}
