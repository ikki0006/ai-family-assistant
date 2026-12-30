// The connector supplies a closed vocabulary, never merchant names or descriptions.
export const flowTypes = [
	"salary",
	"income",
	"living",
	"interest",
	"principal",
	"transfer",
	"investment",
	"card_payment",
	"unknown",
] as const;
export type Flow = {
	id: number;
	day: string;
	amount: number;
	kind: (typeof flowTypes)[number];
};
export type BankTotals = {
	accounts: number;
	count: number;
	income: number;
	salary: number;
	living: number;
	interest: number;
	principal: number;
	excluded: number;
	cardPayments: number;
	unresolved: number;
	unknownIn: number;
	unknownOut: number;
	summary: number | null;
};
export type HouseholdDraft = BankTotals & {
	cardVersion: number;
	needsReview: boolean;
	summaryGap: number | null;
	card: number | null;
	consumption: number | null;
};

export function bankTotals(
	month: string,
	sources: Flow[][],
	count: number,
	summary: number | null,
): BankTotals | null {
	const rows = sources.flat();
	if (
		!count ||
		count !== rows.length ||
		count > 120 ||
		new Set(rows.map((r) => r.id)).size !== count
	)
		return null;
	const total: BankTotals = {
		accounts: sources.length,
		count,
		income: 0,
		salary: 0,
		living: 0,
		interest: 0,
		principal: 0,
		excluded: 0,
		cardPayments: 0,
		unresolved: 0,
		unknownIn: 0,
		unknownOut: 0,
		summary,
	};
	let gross = 0;
	for (const r of rows) {
		gross += Math.abs(r.amount);
		if (
			!r.day.startsWith(`${month}-`) ||
			!Number.isSafeInteger(gross) ||
			!r.amount ||
			!add(total, r)
		)
			return null;
	}
	return total;
}
function add(total: BankTotals, { kind, amount }: Flow) {
	switch (kind) {
		case "income":
		case "salary":
			total.income += amount;
			if (kind === "salary") total.salary += amount;
			return amount > 0;
		case "living":
		case "principal":
		case "interest":
			total[kind] -= amount;
			return amount < 0;
		case "card_payment":
			total.cardPayments -= amount;
			return amount < 0;
		case "transfer":
		case "investment":
			total.excluded++;
			return true;
		case "unknown":
			total.unresolved++;
			if (amount > 0) total.unknownIn += amount;
			else total.unknownOut -= amount;
			return true;
	}
}
export function householdDraft(
	bank: BankTotals,
	cardVersion: number,
	card: number | null,
): HouseholdDraft {
	const subtotal = bank.living + bank.interest;
	const combined = subtotal + (card ?? 0);
	return {
		...bank,
		needsReview:
			bank.unresolved > 0 || (card === null && (bank.cardPayments > 0 || cardVersion > 0)),
		summaryGap: bank.summary === null ? null : bank.summary - subtotal,
		cardVersion,
		card,
		consumption: Number.isSafeInteger(combined) && combined >= 0 ? combined : null,
	};
}
