import type { BankTotals, Flow } from "../../domain/assets/household-import";
import type { Profile } from "../../domain/assets/value";

export interface MoneytreeLink {
	institution_entity_key: string;
	moneytree_account_id: number;
}
export interface MoneytreeEntry {
	account_id: string;
	moneytree: MoneytreeLink;
	balance_yen: number;
	source_updated_at?: string | undefined;
}
export type MonthlyImport = {
	month: string;
	observed_at: string;
	transaction_count: number;
	summary_yen: number | null;
	accounts: {
		account_id: string;
		moneytree: MoneytreeLink;
		account_currency: "JPY";
		transactions: Flow[];
	}[];
};
export interface SyncResult {
	account_id: string;
	status: "saved" | "already_saved" | "conflict" | "unmatched" | "invalid_amount" | "stale";
	record?: BalanceRecord;
}
export interface BalanceAccount {
	id: string;
	display_name: string;
	currency: "JPY";
	profile: Profile;
	version: number;
	moneytree: MoneytreeLink | null;
	moneytree_relink_required?: true;
}
export interface BalanceRecord {
	sequence: number;
	account_id: string;
	balance_yen: number;
	as_of: string;
	recorded_at: string;
	source: "user_reported" | "moneytree";
	observed_at: string | null;
	source_updated_at: string | null;
}
export interface BalanceInput {
	account_id: string;
	balance_yen: number;
	as_of: string;
	idempotency_key: string;
}
export interface BalanceRepository {
	create(
		owner: string,
		name: string,
		profile?: Profile,
		moneytree?: MoneytreeLink,
		id?: string,
	): Promise<BalanceAccount>;
	link(id: string, version: number, moneytree: MoneytreeLink | null): Promise<BalanceAccount>;
	propose(
		month: string,
		observed: string,
		totals: BankTotals,
		sources: BalanceAccount[],
	): Promise<"pending" | "already_recorded" | "already_pending">;
	sync(observed: string, entries: MoneytreeEntry[]): Promise<SyncResult[]>;
	accounts(): Promise<BalanceAccount[]>;
	record(owner: string, input: BalanceInput): Promise<BalanceRecord>;
	history(account: string, from: string, to: string, limit: number): Promise<BalanceRecord[]>;
	latest(): Promise<{ account: BalanceAccount; record: BalanceRecord | null; invalid: boolean }[]>;
}
export class BalanceError extends Error {}
