import type { FundEdit, Funds, fundView } from "../../domain/assets/funds";
import type { Household, householdView } from "../../domain/assets/household";
import type { monthlyReview } from "../../domain/assets/review";
import type { Spending, spendingView } from "../../domain/assets/spending";
import type { AssetSettings, goalProgress, summarize } from "../../domain/assets/summary";
import type { Account, Entry, Profile, Target } from "../../domain/assets/value";
export type AssetChange =
	| ({ type: "household" } & Household)
	| FundEdit
	| ({ type: "settings" } & AssetSettings)
	| { type: "create"; name: string; profile: Profile; id: string }
	| ({ type: "profile"; profile: Profile } & Target)
	| ({ type: "record" } & Entry);
export interface AssetStore {
	selectReview(month: string, key: string): Promise<boolean>;
	household(): Promise<Household[]>;
	saveHousehold(row: Household): Promise<boolean>;
	spending(from: string, to: string): Promise<Spending[]>;
	saveSpending(value: Spending): Promise<boolean>;
	funds(): Promise<Funds>;
	saveFunds(state: Funds, targets: Target[]): Promise<boolean>;
	settings(): Promise<AssetSettings>;
	saveSettings(settings: AssetSettings): Promise<boolean>;
	accounts(now: string): Promise<Account[]>;
	profile(id: string): Promise<Profile | null>;
	create(owner: string, id: string, name: string, profile: Profile): Promise<boolean>;
	configure(target: Target, profile: Profile): Promise<boolean>;
	save(entry: Entry, now: string): Promise<boolean>;
}
export interface AssetPanel {
	spending(month: string): Promise<ReturnType<typeof spendingView>>;
	saveSpending(value: Spending): Promise<"ok" | "invalid" | "conflict">;
	web(): Promise<
		Awaited<ReturnType<AssetPanel["load"]>> & {
			funds: ReturnType<typeof fundView>;
			household: ReturnType<typeof householdView>;
			review: Omit<NonNullable<ReturnType<typeof monthlyReview>>, "key"> | null;
		}
	>;
	load(): Promise<{
		settings: AssetSettings;
		progress: ReturnType<typeof goalProgress>;
		accounts: Account[];
		summary: ReturnType<typeof summarize>;
	}>;
	change(owner: string, change: AssetChange): Promise<"ok" | "invalid" | "conflict">;
}
