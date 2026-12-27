export interface BalanceAccount {
	id: string;
	display_name: string;
	currency: "JPY";
}
export interface BalanceRecord {
	sequence: number;
	account_id: string;
	balance_yen: number;
	as_of: string;
	recorded_at: string;
}
export interface BalanceInput {
	account_id: string;
	balance_yen: number;
	as_of: string;
	idempotency_key: string;
}
export interface BalanceRepository {
	create(owner: string, name: string): Promise<BalanceAccount>;
	accounts(): Promise<BalanceAccount[]>;
	record(owner: string, input: BalanceInput): Promise<BalanceRecord>;
	history(account: string, from: string, to: string, limit: number): Promise<BalanceRecord[]>;
	latest(): Promise<{ account: BalanceAccount; record: BalanceRecord | null; invalid: boolean }[]>;
}
export class BalanceError extends Error {}
