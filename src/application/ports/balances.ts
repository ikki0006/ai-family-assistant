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
	accounts(owner: string): Promise<BalanceAccount[]>;
	record(owner: string, input: BalanceInput): Promise<BalanceRecord>;
	history(
		owner: string,
		account: string,
		from: string,
		to: string,
		limit: number,
	): Promise<BalanceRecord[]>;
	latest(owner: string): Promise<{ account: BalanceAccount; record: BalanceRecord | null }[]>;
}
export class BalanceError extends Error {}
