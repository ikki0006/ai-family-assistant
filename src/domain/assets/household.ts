import type { fundView } from "./funds";
import type { HouseholdDraft } from "./household-import";
import { shiftMonth } from "./spending";
import { month as balanceMonth, monthlyDelta } from "./summary";
import type { Account } from "./value";

export type Household = {
	month: string;
	version: number;
	income: number | null;
	consumption: number | null;
	principal?: number | null | undefined;
};
export type HouseholdRecord = Household & {
	direct?: { name: string; yen: number }[];
	draft?: HouseholdDraft;
};
export function cashResult(row: Household) {
	const { income, consumption } = row;
	if (income === null || consumption === null) return null;
	const savings = income - consumption;
	const rate = income > 0 ? ((100 * savings) / income).toFixed(1) : null;
	return { savings, rate };
}
export function householdView(
	rows: HouseholdRecord[],
	funds: ReturnType<typeof fundView>,
	accounts: Account[] = [],
) {
	const included = accounts.filter((a) => a.profile.included);
	const past = Array.from({ length: 12 }, (_, i) => shiftMonth(funds.month, -1 - i));
	const months = [...new Set([...past, ...rows.map((r) => r.month)])].sort().reverse();
	const current = funds.goals.length > 0 ? funds.monthly : null;
	return months.map((month) => {
		const row: HouseholdRecord = rows.find((r) => r.month === month) ?? {
			month,
			version: 0,
			income: null,
			consumption: null,
			principal: null,
		};
		const auto = row.draft && !row.draft.needsReview ? row.draft : undefined;
		const values = auto
			? { ...row, income: auto.income, consumption: auto.consumption, principal: auto.principal }
			: row;
		const result = cashResult(values);
		const available =
			result && values.principal != null ? BigInt(result.savings) - BigInt(values.principal) : null;
		const difference =
			available !== null && current !== null ? String(available - BigInt(current)) : null;
		const netChange = result
			? monthlyDelta(balanceMonth(included, month), balanceMonth(included, shiftMonth(month, -1)))
			: null;
		return { ...values, available: available?.toString() ?? null, result, difference, netChange };
	});
}
