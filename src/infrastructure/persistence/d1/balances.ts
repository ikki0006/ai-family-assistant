import {
	type BalanceAccount,
	BalanceError,
	type BalanceRecord,
	type BalanceRepository,
} from "../../../application/ports/balances";
const fields = "sequence, account_id, balance_yen, as_of, recorded_at";
export function createBalanceRepository(
	db: D1Database,
	now: () => number = Date.now,
): BalanceRepository {
	async function requireAccount(owner: string, id: string) {
		const account = await db
			.prepare("SELECT id FROM private_balance_accounts WHERE owner_id=? AND id=?")
			.bind(owner, id)
			.first();
		if (!account) throw new BalanceError("account_not_found");
	}
	return {
		async create(owner, name) {
			const account: BalanceAccount = {
				id: crypto.randomUUID(),
				display_name: name,
				currency: "JPY",
			};
			await db
				.prepare("INSERT INTO private_balance_accounts(id,owner_id,display_name) VALUES(?,?,?)")
				.bind(account.id, owner, name)
				.run();
			return account;
		},
		async accounts(owner) {
			return (
				await db
					.prepare(
						"SELECT id,display_name,currency FROM private_balance_accounts WHERE owner_id=? ORDER BY id",
					)
					.bind(owner)
					.all<BalanceAccount>()
			).results;
		},
		async record(owner, input) {
			await requireAccount(owner, input.account_id);
			const result = await db.batch([
				db
					.prepare(
						"INSERT INTO private_balance_records(owner_id,account_id,balance_yen,as_of,recorded_at,idempotency_key) SELECT ?,id,?,?,?,? FROM private_balance_accounts WHERE owner_id=? AND id=? ON CONFLICT(owner_id,idempotency_key) DO NOTHING",
					)
					.bind(
						owner,
						input.balance_yen,
						input.as_of,
						new Date(now()).toISOString(),
						input.idempotency_key,
						owner,
						input.account_id,
					),
				db
					.prepare(
						`SELECT ${fields} FROM private_balance_records WHERE owner_id=? AND idempotency_key=?`,
					)
					.bind(owner, input.idempotency_key),
			]);
			const saved = result[1]?.results[0] as unknown as BalanceRecord | undefined;
			if (!saved) throw new BalanceError("account_not_found");
			if (
				saved.account_id !== input.account_id ||
				saved.balance_yen !== input.balance_yen ||
				saved.as_of !== input.as_of
			)
				throw new BalanceError("idempotency_conflict");
			return saved;
		},
		async history(owner, account, from, to, limit) {
			await requireAccount(owner, account);
			return (
				await db
					.prepare(
						`SELECT ${fields} FROM private_balance_records WHERE owner_id=? AND account_id=? AND as_of>=? AND as_of<=? ORDER BY as_of DESC,sequence DESC LIMIT ?`,
					)
					.bind(owner, account, from, to, limit)
					.all<BalanceRecord>()
			).results;
		},
		async latest(owner) {
			// A D1 batch reads accounts and snapshots in the same transaction.
			const rows = await db.batch([
				db
					.prepare(
						"SELECT id,display_name,currency FROM private_balance_accounts WHERE owner_id=? ORDER BY id",
					)
					.bind(owner),
				db
					.prepare(
						`SELECT ${fields} FROM (SELECT ${fields}, ROW_NUMBER() OVER (PARTITION BY account_id ORDER BY as_of DESC,sequence DESC) AS position FROM private_balance_records WHERE owner_id=?) WHERE position=1`,
					)
					.bind(owner),
			]);
			const accounts = rows[0]?.results as unknown as BalanceAccount[];
			const records = rows[1]?.results as unknown as BalanceRecord[];
			return accounts.map((account) => ({
				account,
				record: records.find((record) => record.account_id === account.id) ?? null,
			}));
		},
	};
}
