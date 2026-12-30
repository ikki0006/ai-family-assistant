import type { Portfolio } from "./assets";
type Funds = Portfolio["funds"];
export function timeline(goals: Funds["goals"]) {
	const years = new Map<string, Funds["goals"]>();
	for (const g of [...goals].sort((a, b) => a.month.localeCompare(b.month))) {
		const year = g.month.slice(0, 4);
		const group = years.get(year) ?? [];
		group.push(g);
		years.set(year, group);
	}
	return [...years].map(([year, items]) => ({
		year,
		items,
		total: items.reduce((n, g) => n + BigInt(g.yen), 0n),
	}));
}
