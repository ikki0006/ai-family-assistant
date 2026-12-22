import { BalanceError, type BalanceInput, type BalanceRepository } from "../ports/balances";

export function balanceDate(value: string): string {
	const match =
		/^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.exec(value);
	if (!match || !Number.isFinite(Date.parse(value))) throw new BalanceError("invalid_datetime");
	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);
	const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
	if (year < 100 || month < 1 || month > 12 || day < 1 || day > days || /T24:/.test(value))
		throw new BalanceError("invalid_datetime");
	const normalized = new Date(value).toISOString();
	if (!/^\d{4}-/.test(normalized)) throw new BalanceError("invalid_datetime");
	return normalized;
}
export function manageBalances(repo: BalanceRepository, owner: string) {
	if (!owner) throw new BalanceError("unauthorized");
	return {
		createAccount(name: string) {
			const display = name.trim();
			if (!display || display.length > 80) throw new BalanceError("invalid_display_name");
			return repo.create(owner, display);
		},
		listAccounts: () => repo.accounts(owner),
		recordBalance(input: BalanceInput) {
			if (!Number.isSafeInteger(input.balance_yen)) throw new BalanceError("invalid_amount");
			if (!/^[A-Za-z0-9_-]{8,128}$/.test(input.idempotency_key))
				throw new BalanceError("invalid_idempotency_key");
			return repo.record(owner, { ...input, as_of: balanceDate(input.as_of) });
		},
		history(account: string, from: string, to: string, limit: number) {
			const start = balanceDate(from);
			const end = balanceDate(to);
			if (start > end || !Number.isInteger(limit) || limit < 1 || limit > 100)
				throw new BalanceError("invalid_history_range");
			return repo.history(owner, account, start, end, limit);
		},
		async summary() {
			const accounts = await repo.latest(owner);
			const total = accounts.reduce(
				(sum, entry) => sum + BigInt(entry.record?.balance_yen ?? 0),
				0n,
			);
			return {
				accounts,
				currency: "JPY",
				total_yen: total.toString(),
				total_encoding: "decimal_integer_string",
				source: "user_reported",
				bank_verified: false,
				note: "本人が提供した各口座の最新スナップショットの合計です。基準日時は口座ごとに異なり、現在の実残高ではありません。未記録口座は合計に含みません。",
			};
		},
	};
}
