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
export const purposes = [
	"住居",
	"水道光熱",
	"通信",
	"保険",
	"食費",
	"外食",
	"日用品",
	"交通",
	"医療",
	"教育・育児",
	"娯楽",
	"税・社会保険",
	"その他",
] as const;
type Purpose = (typeof purposes)[number];
export type Flow = {
	purpose?: Purpose | undefined;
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
	purposes?: Partial<Record<Purpose, number>>;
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
	needsReview: boolean;
	summaryGap: number | null;
	consumption: number;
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
function add(total: BankTotals, { kind, amount, purpose }: Flow) {
	if (purpose !== undefined) {
		if (kind !== "living" || !purposes.includes(purpose)) return false;
		total.purposes ??= {};
		const groups = total.purposes;
		groups[purpose] = (groups[purpose] ?? 0) - amount;
	}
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
// Bank payments use the posting month. The card ledger describes usage only.
export function householdDraft(bank: BankTotals): HouseholdDraft {
	const consumption = bank.living + bank.interest + bank.cardPayments;
	return {
		...bank,
		consumption,
		needsReview: bank.unresolved > 0,
		summaryGap: bank.summary === null ? null : bank.summary - consumption,
	};
}
export function directSpending(bank: BankTotals) {
	const groups = Object.entries(bank.purposes ?? {}).map(([name, yen]) => ({ name, yen }));
	const rest = bank.living - groups.reduce((n, g) => n + g.yen, 0);
	if (rest > 0) groups.push({ name: "用途情報なし", yen: rest });
	return groups.sort((a, b) => b.yen - a.yen);
}
