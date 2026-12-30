import {
	type BalanceAccount,
	BalanceError,
	type BalanceRecord,
	type BalanceRepository,
	type MoneytreeEntry,
	type MoneytreeLink,
	type SyncResult,
} from "../../../application/ports/balances";
import { type Profile, matchesBalance } from "../../../domain/assets/value";

// Bind ?1 to the authenticated family. A relink or profile edit increments version.
export const bankScope = `(SELECT group_concat(id||':'||version,',' ORDER BY id)
 FROM private_balance_accounts WHERE family_group=?1 AND json_extract(profile,'$.included')=1
 AND json_extract(profile,'$.category')='預貯金' AND json_extract(profile,'$.plan')='通常'
 AND json_type(moneytree,'$.moneytree_account_id')='integer')`;
const fields =
	"sequence, account_id, balance_yen, as_of, recorded_at, source, observed_at, source_updated_at";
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
function linkValue(link: MoneytreeLink | null) {
	return link === null
		? null
		: JSON.stringify({
				institution_entity_key: link.institution_entity_key,
				moneytree_account_id: link.moneytree_account_id,
			});
}
const columns = "id,display_name,currency,profile,version,moneytree";
type AccountRow = Omit<BalanceAccount, "profile" | "moneytree"> & {
	profile: string;
	moneytree: string | null;
};
function accountView(row: AccountRow): BalanceAccount {
	const link = row.moneytree ? JSON.parse(row.moneytree) : null;
	const relink = link !== null && !Number.isSafeInteger(link.moneytree_account_id);
	return {
		...row,
		profile: JSON.parse(row.profile),
		moneytree: relink ? null : link,
		...(relink ? { moneytree_relink_required: true } : {}),
	};
}
function linked(row: AccountRow | null) {
	if (!row) throw new BalanceError("link_conflict");
	return accountView(row);
}

function syncStatements(
	db: D1Database,
	group: string,
	entry: MoneytreeEntry,
	version: number,
	observed: string,
	current: string,
	day: string,
) {
	const { account_id: id, balance_yen: yen, source_updated_at: updated } = entry;
	const key = `moneytree:${id}:${day}`;
	const at = updated ?? observed;
	return [
		db
			.prepare(`INSERT INTO private_balance_records(owner_id,account_id,balance_yen,as_of,recorded_at,idempotency_key,source,observed_at,source_updated_at,account_version)
 SELECT a.owner_id,a.id,?,?,?,?,'moneytree',?,?,a.version FROM private_balance_accounts a
 WHERE a.family_group=? AND a.id=? AND a.version=? AND a.moneytree=?
 AND NOT EXISTS (SELECT 1 FROM private_balance_records r WHERE r.owner_id=a.owner_id AND r.account_id=a.id AND r.as_of>=?)
 ON CONFLICT(owner_id,idempotency_key) DO NOTHING`)
			.bind(
				yen,
				at,
				current,
				key,
				observed,
				updated ?? null,
				group,
				id,
				version,
				linkValue(entry.moneytree),
				at,
			),
		db
			.prepare(
				`SELECT ${fields} ${join} WHERE a.family_group=? AND a.id=? AND a.version=? AND r.account_version=a.version AND r.idempotency_key=?`,
			)
			.bind(group, id, version, key),
	];
}
function outcome(
	entry: MoneytreeEntry,
	saved: BalanceRecord | undefined,
	inserted: boolean,
): SyncResult {
	const { account_id } = entry;
	if (!saved) return { account_id, status: "stale" };
	if (
		saved.balance_yen !== entry.balance_yen ||
		saved.source_updated_at !== (entry.source_updated_at ?? null)
	)
		return { account_id, status: "conflict" };
	return { account_id, status: inserted ? "saved" : "already_saved", record: saved };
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
		`SELECT ${columns} FROM private_balance_accounts WHERE family_group=? ORDER BY id`,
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
		async create(owner, name, profile, moneytree, id = crypto.randomUUID()) {
			const json = JSON.stringify(profile ?? registered);
			const link = linkValue(moneytree ?? null);
			const [insert, read] = await db.batch<AccountRow>([
				db
					.prepare(`INSERT INTO private_balance_accounts(id,owner_id,display_name,family_group,profile,moneytree)
 VALUES (?,?,?,?,?,?) ON CONFLICT DO NOTHING`)
					.bind(id, owner, name, group, json, link),
				db
					.prepare(`SELECT ${columns} FROM private_balance_accounts
 WHERE id=? AND owner_id=? AND family_group=?`)
					.bind(id, owner, group),
			]);
			const row = read?.results[0];
			if (!row) throw new BalanceError("link_conflict");
			if (
				!insert?.meta.changes &&
				(row.display_name !== name || row.profile !== json || row.moneytree !== link)
			)
				throw new BalanceError("idempotency_conflict");
			return accountView(row);
		},
		async link(id, version, moneytree) {
			const row = await db
				.prepare(`UPDATE OR IGNORE private_balance_accounts SET moneytree=?,version=version+1
 WHERE family_group=? AND id=? AND version=? RETURNING ${columns}`)
				.bind(linkValue(moneytree), group, id, version)
				.first<AccountRow>();
			return linked(row);
		},
		async propose(month, observed, totals, sources) {
			const at = now();
			const stamp = Date.parse(observed);
			const jstMonth = (ms: number) => new Date(ms + 32400000).toISOString().slice(0, 7);
			if (stamp > at || at - stamp > 86400000 || jstMonth(stamp) !== jstMonth(at))
				throw new BalanceError("invalid_datetime");
			const scope = sources
				.map((a) => `${a.id}:${a.version}`)
				.sort()
				.join(",");
			const payload = JSON.stringify({ observed, scope, totals });
			const [write, read] = await db.batch<{ proposal: string | null }>([
				db
					.prepare(`INSERT INTO family_asset_household(group_id,month,version,proposal)
 SELECT ?1,?2,1,?3 WHERE ${bankScope}=?4
 ON CONFLICT(group_id,month) DO UPDATE SET version=version+1,proposal=excluded.proposal
 WHERE proposal IS NOT NULL AND json_extract(proposal,'$.fixed') IS NULL AND json_extract(proposal,'$.observed')<?5`)
					.bind(group, month, payload, scope, observed),
				db
					.prepare(
						"SELECT CASE WHEN json_extract(proposal,'$.fixed') IS NULL THEN proposal END proposal FROM family_asset_household WHERE group_id=? AND month=?",
					)
					.bind(group, month),
			]);
			if (write?.meta.changes) return "pending";
			const row = read?.results[0];
			if (row?.proposal === null) return "already_recorded";
			if (row?.proposal === payload) return "already_pending";
			throw new BalanceError("stale_proposal");
		},
		async sync(observed, entries) {
			const current = new Date(now()).toISOString();
			if (observed > current) throw new BalanceError("invalid_datetime");
			const day = new Date(Date.parse(observed) + 9 * 3600000).toISOString().slice(0, 10);
			const rows = (await accounts.bind(group).all<AccountRow>()).results;
			const statements: D1PreparedStatement[] = [];
			const pending = entries.map((entry): SyncResult | number => {
				const { account_id } = entry;
				const row = rows.find((a) => a.id === account_id);
				if (!row || row.moneytree !== linkValue(entry.moneytree))
					return { account_id, status: "unmatched" };
				if (!matchesBalance(accountView(row).profile, entry.balance_yen))
					return { account_id, status: "invalid_amount" };
				const index = statements.length;
				statements.push(...syncStatements(db, group, entry, row.version, observed, current, day));
				return index;
			});
			const results = statements.length ? await db.batch<BalanceRecord>(statements) : [];
			return pending.map((item, i) => {
				if (typeof item !== "number") return item;
				const entry = entries[i];
				const insert = results[item];
				const read = results[item + 1];
				if (!entry || !insert || !read) throw new BalanceError("sync_failed");
				return outcome(entry, read.results[0], insert.meta.changes === 1);
			});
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
