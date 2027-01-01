import type { FundEdit, Funds, fundView } from "../../domain/assets/funds";
import type { Household, HouseholdRecord, householdView } from "../../domain/assets/household";
import type { planReview, spendingReview } from "../../domain/assets/review";
import type { Spending, SpendingSummary, spendingView } from "../../domain/assets/spending";
import type { AssetSettings, goalProgress, summarize } from "../../domain/assets/summary";
import type { Account, Entry, Profile, Target } from "../../domain/assets/value";
export type HouseholdChange = Household & { fromBank?: boolean | undefined };
export type AssetChange =
	| ({ type: "household" } & HouseholdChange)
	| FundEdit
	| ({ type: "settings" } & AssetSettings)
	| { type: "create"; name: string; profile: Profile; id: string }
	| ({ type: "profile"; profile: Profile } & Target)
	| ({ type: "record" } & Entry);
export interface AssetStore {
	purposeRules?(): Promise<import("../../domain/assets/spending").PurposeRule[]>;
	household(syncMonth?: string): Promise<HouseholdRecord[]>;
	saveHousehold(row: HouseholdChange, syncMonth?: string): Promise<boolean>;
	spendingSummary(
		from: string,
		to: string,
		scope?: "comparison" | "available",
	): Promise<SpendingSummary[]>;
	spending(from: string, to: string): Promise<Spending[]>;
	saveSpending(value: Spending): Promise<boolean>;
	funds(): Promise<Funds>;
	saveFunds(state: Funds, targets: Target[]): Promise<boolean>;
	settings(): Promise<AssetSettings>;
	saveSettings(settings: AssetSettings): Promise<boolean>;
	accounts(now: string, scope?: "monthly"): Promise<Account[]>;
	profile(id: string): Promise<Profile | null>;
	create(owner: string, id: string, name: string, profile: Profile): Promise<boolean>;
	configure(target: Target, profile: Profile): Promise<boolean>;
	save(entry: Entry, now: string): Promise<boolean>;
}
export type CardReview = ReturnType<typeof spendingView<SpendingSummary>> & {
	comparison?: ReturnType<typeof import("../../domain/assets/statement-comparison").comparedPeriod>;
	nearbyMonths?: string[];
};
type MonthlyReview = {
	funds: ReturnType<typeof fundView>;
	household: ReturnType<typeof householdView>;
	review: ReturnType<typeof planReview | typeof spendingReview>;
};
export interface AssetPanel {
	allocations(): Promise<{ name: string; confirmed: string; held: number }[]>;
	spendingPeriod(months: string[]): Promise<CardReview[]>;
	planning(): Promise<Pick<MonthlyReview, "household" | "funds"> & { accounts: Account[] }>;
	review(): Promise<MonthlyReview>;
	monthlyReview(
		target?: string,
		observedAt?: number,
	): Promise<MonthlyReview & { cards: CardReview }>;
	spending(
		month: string,
		cardId?: string,
		observedAt?: number,
	): Promise<ReturnType<typeof spendingView<Spending>> & Pick<CardReview, "comparison">>;
	saveSpending(value: Spending): Promise<"ok" | "invalid" | "conflict">;
	web(): Promise<Awaited<ReturnType<AssetPanel["load"]>> & MonthlyReview>;
	load(): Promise<{
		settings: AssetSettings;
		progress: ReturnType<typeof goalProgress>;
		accounts: Account[];
		summary: ReturnType<typeof summarize>;
	}>;
	change(owner: string, change: AssetChange): Promise<"ok" | "invalid" | "conflict">;
}
