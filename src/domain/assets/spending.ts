export type Purchase = { key: string; day: string; shop: string; yen: number };
export type Spending = {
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
export type SpendingSummary = Pick<Spending, "month" | "source" | "complete"> & {
	totals: { shop: string; count: number; yen: number; refund: number }[];
};
function grouped(period: Spending | SpendingSummary) {
	const shops = new Map<string, { count: number; yen: number; refund: boolean }>();
	let total = 0;
	if ("totals" in period) {
		for (const { shop, count, yen, refund } of period.totals) {
			shops.set(shop, { count, yen, refund: !!refund });
			total += yen;
		}
		return { shops, total };
	}
	for (const r of period.entries) {
		const s = shops.get(r.shop) ?? { count: 0, yen: 0, refund: false };
		s.yen += r.yen;
		if (r.yen < 0) s.refund = true;
		else s.count++;
		shops.set(r.shop, s);
		total += r.yen;
	}
	return { total, shops };
}
function compare(current: ReturnType<typeof grouped>, past: ReturnType<typeof grouped>[]) {
	return [...current.shops]
		.map(([shop, item]) => {
			const history = past.map((p) => p.shops.get(shop));
			const sum = history.reduce((n, s) => n + (s?.yen ?? 0), 0);
			const times = history.reduce((n, s) => n + (s?.count ?? 0), 0);
			const delta = history.length === 3 ? item.yen * 3 - sum : 0;
			const clean = !item.refund && !history.some((s) => s?.refund);
			const candidate =
				history.length === 3 &&
				clean &&
				times > 0 &&
				item.count > 1 &&
				item.count * 3 > times &&
				delta > 0;
			const recurring =
				history.length === 3 &&
				clean &&
				history.every((s) => s?.yen === item.yen && s?.count === 1) &&
				item.count === 1;
			return {
				shop,
				...item,
				previous: past.length ? (history[0]?.yen ?? 0) : null,
				candidate,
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
) {
	const current = rows.find((r) => r.month === month) ?? {
		month,
		version: 0,
		source: "",
		complete: false,
		entries: [],
	};
	const stats = grouped(current);
	const past = [];
	if (current.complete && month < today) {
		for (let i = 1; i <= 3; i++) {
			const old = rows.find((r) => r.month === shiftMonth(month, -i));
			if (!old?.complete || cardName(old.source) !== cardName(current.source)) break;
			past.push(grouped(old));
		}
	}
	const shops = compare(stats, past);
	const suggestion = shops.filter((s) => s.candidate).sort((a, b) => b.delta - a.delta)[0] ?? null;
	return {
		current,
		total: stats.total,
		previous: past[0]?.total ?? null,
		periods: past.length,
		average: past.length === 3 ? Math.round(past.reduce((n, r) => n + r.total, 0) / 3) : null,
		shops,
		suggestion,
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
