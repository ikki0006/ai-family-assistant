import type { fundView } from "./funds";
import { shiftMonth } from "./spending";
import { month as balanceMonth, monthlyDelta } from "./summary";
import type { Account } from "./value";

export type Household = {
	month: string;
	version: number;
	income: number | null;
	consumption: number | null;
};
export function cashResult(row: Household) {
	const { income, consumption } = row;
	if (income === null || consumption === null) return null;
	const savings = income - consumption;
	const rate = income > 0 ? ((100 * savings) / income).toFixed(1) : null;
	return { savings, rate };
}
export function householdView(
	rows: Household[],
	funds: ReturnType<typeof fundView>,
	accounts: Account[] = [],
) {
	const included = accounts.filter((a) => a.profile.included);
	const past = Array.from({ length: 12 }, (_, i) => shiftMonth(funds.month, -1 - i));
	const months = [...new Set([...past, ...rows.map((r) => r.month)])].sort().reverse();
	const current = funds.goals.length > 0 ? funds.monthly : null;
	return months.map((month) => {
		const row = rows.find((r) => r.month === month) ?? {
			month,
			version: 0,
			income: null,
			consumption: null,
		};
		const result = cashResult(row);
		const difference =
			result && current !== null ? String(BigInt(result.savings) - BigInt(current)) : null;
		const netChange = result
			? monthlyDelta(balanceMonth(included, month), balanceMonth(included, shiftMonth(month, -1)))
			: null;
		return { ...row, result, difference, netChange };
	});
}
