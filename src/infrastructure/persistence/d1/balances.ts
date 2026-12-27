import {
	type BalanceAccount,
	BalanceError,
	type BalanceRecord,
	type BalanceRepository,
} from "../../../application/ports/balances";
import { type Profile, matchesBalance } from "../../../domain/assets/value";

const fields = "sequence, account_id, balance_yen, as_of, recorded_at";
const registered: Profile = {
	category: "未分類",
	liquid: "未確認",
	plan: "未確認",
	bank: "",
	holder: "",
	included: true,
};
const join =
	"FROM private_balance_records r JOIN private_balance_accounts a ON a.id=r.account_id AND a.owner_id=r.owner_id";
type AccountRow = BalanceAccount & { profile: string };
function accountView({ id, display_name, currency }: AccountRow): BalanceAccount {
	return { id, display_name, currency };
}
function totals(rows: AccountRow[], records: BalanceRecord[]) {
	const latest = new Map(records.map((r) => [r.account_id, r]));
	return rows.flatMap((row) => {
		const profile: Profile = JSON.parse(row.profile);
		if (!profile.included) return [];
		const record = latest.get(row.id) ?? null;
		const invalid = record !== null && !matchesBalance(profile, record.balance_yen);
		return [{ account: accountView(row), invalid, record: invalid ? null : record }];
	});
}
export function createBalanceRepository(
	db: D1Database,
	group: string,
	now: () => number = Date.now,
): BalanceRepository {
	const accounts = db.prepare(
		"SELECT a.id,a.display_name,a.currency,a.profile FROM private_balance_accounts a WHERE a.family_group=? ORDER BY a.id",
	);
	async function requireAccount(id: string) {
		const row = await db
			.prepare("SELECT profile,version FROM private_balance_accounts WHERE family_group=? AND id=?")
			.bind(group, id)
			.first<{ profile: string; version: number }>();
		if (!row) throw new BalanceError("account_not_found");
		return { profile: JSON.parse(row.profile) as Profile, version: row.version };
	}
	return {
		async create(owner, name) {
			const account: BalanceAccount = {
				id: crypto.randomUUID(),
				display_name: name,
				currency: "JPY",
			};
			await db
				.prepare(
					"INSERT INTO private_balance_accounts(id,owner_id,display_name,family_group,profile) VALUES (?,?,?,?,?)",
				)
				.bind(account.id, owner, name, group, JSON.stringify(registered))
				.run();
			return account;
		},
		async accounts() {
			return (await accounts.bind(group).all<AccountRow>()).results.map(accountView);
		},
		async record(owner, input) {
			const { profile, version } = await requireAccount(input.account_id);
			const current = new Date(now()).toISOString();
			if (input.as_of > current) throw new BalanceError("invalid_datetime");
			if (!matchesBalance(profile, input.balance_yen)) throw new BalanceError("invalid_amount");
			const key = `mcp:${owner}:${input.idempotency_key}`;
			const result = await db.batch([
				db
					.prepare(`INSERT INTO private_balance_records(owner_id,account_id,balance_yen,as_of,recorded_at,idempotency_key)
 SELECT a.owner_id,a.id,?,?,?,? FROM private_balance_accounts a WHERE a.family_group=? AND a.id=? AND a.version=?
 ON CONFLICT(owner_id,idempotency_key) DO NOTHING`)
					.bind(input.balance_yen, input.as_of, current, key, group, input.account_id, version),
				db
					.prepare(
						`SELECT ${fields} ${join} WHERE a.family_group=? AND a.id=? AND r.idempotency_key=?`,
					)
					.bind(group, input.account_id, key),
			]);
			const saved = result[1]?.results[0] as unknown as BalanceRecord | undefined;
			if (
				!saved ||
				saved.account_id !== input.account_id ||
				saved.balance_yen !== input.balance_yen ||
				saved.as_of !== input.as_of
			)
				throw new BalanceError("idempotency_conflict");
			return saved;
		},
		async history(account, from, to, limit) {
			await requireAccount(account);
			return (
				await db
					.prepare(
						`SELECT ${fields} ${join} WHERE a.family_group=? AND a.id=? AND as_of>=? AND as_of<=? ORDER BY as_of DESC,sequence DESC LIMIT ?`,
					)
					.bind(group, account, from, to, limit)
					.all<BalanceRecord>()
			).results;
		},
		async latest() {
			const rows = await db.batch([
				accounts.bind(group),
				db
					.prepare(
						`SELECT ${fields} FROM (SELECT ${fields},ROW_NUMBER() OVER(PARTITION BY account_id ORDER BY as_of DESC,sequence DESC) AS position ${join} WHERE a.family_group=? AND as_of<=?) WHERE position=1`,
					)
					.bind(group, new Date(now()).toISOString()),
			]);
			return totals(
				rows[0]?.results as unknown as AccountRow[],
				rows[1]?.results as unknown as BalanceRecord[],
			);
		},
	};
}
