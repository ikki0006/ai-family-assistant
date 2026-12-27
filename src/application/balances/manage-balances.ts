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
		listAccounts: () => repo.accounts(),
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
			return repo.history(account, start, end, limit);
		},
		async summary() {
			const accounts = await repo.latest();
			const hasRecords = accounts.some((entry) => entry.record !== null);
			const complete = hasRecords && accounts.every((entry) => entry.record !== null);
			const total = accounts.reduce(
				(sum, entry) => sum + BigInt(entry.record?.balance_yen ?? 0),
				0n,
			);
			return {
				accounts,
				currency: "JPY",
				total_yen: hasRecords ? total.toString() : null,
				complete,
				total_encoding: "decimal_integer_string",
				source: "user_reported",
				bank_verified: false,
				note: accounts.some((entry) => entry.invalid)
					? "要訂正。分類と金額の符号が合わない口座（invalid=true）を除外しています。資産画面で確認してください。"
					: !hasRecords
						? "集計できる記録がありません。"
						: complete
							? "各口座の最新申告額を合計しています。基準日時は口座ごとに異なります。"
							: "未記録の口座を除いた暫定合計です。",
			};
		},
	};
}
