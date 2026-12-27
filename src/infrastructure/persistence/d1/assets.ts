import type { AssetStore } from "../../../application/ports/assets";
import type { Account, Profile, Snapshot } from "../../../domain/assets/value";
const head =
	"COALESCE((SELECT max(sequence) FROM private_balance_records r WHERE r.owner_id=a.owner_id AND r.account_id=a.id),0)";
type Row = { seq: number; yen: number; at: string; details: string | null };
function snapshot(row: Row): Snapshot {
	return {
		seq: row.seq,
		at: row.at,
		yen: row.yen,
		details: row.details ? JSON.parse(row.details) : null,
	};
}
export function assetStore(db: D1Database, group: string): AssetStore {
	return {
		async accounts(owner, now) {
			const rows = await db
				.prepare(`WITH visible AS (
 SELECT * FROM private_balance_accounts WHERE (owner_id=? AND family_group IS NULL) OR family_group=?
 ), ranked AS (
 SELECT account_id,sequence seq,balance_yen yen,as_of at,details,
 row_number() OVER (PARTITION BY account_id ORDER BY as_of DESC,sequence DESC) pos
  ,row_number() OVER (PARTITION BY account_id,strftime('%Y-%m',as_of,'+9 hours') ORDER BY as_of DESC,sequence DESC) month_pos FROM private_balance_records WHERE as_of<=? AND account_id IN (SELECT id FROM visible))
 SELECT (a.owner_id=?) mine,a.id,a.display_name name,a.profile,a.version,${head} head,r.seq,r.yen,r.at,r.details
 FROM visible a LEFT JOIN ranked r ON a.id=r.account_id AND (r.pos<=100 OR r.month_pos=1)
 ORDER BY a.display_name,a.id,r.pos`)
				.bind(owner, group, now, owner)
				.all<
					Row & {
						mine: number;
						id: string;
						name: string;
						profile: string | null;
						version: number;
						head: number;
					}
				>();
			const result = new Map<string, Account>();
			for (const r of rows.results) {
				const account: Account = result.get(r.id) ?? {
					id: r.id,
					mine: !!r.mine,
					name: r.name,
					profile: r.profile ? JSON.parse(r.profile) : null,
					version: r.version,
					head: r.head,
					history: [],
				};
				if (r.seq) account.history.push(snapshot(r));
				result.set(r.id, account);
			}
			return [...result.values()];
		},
		async profile(owner, id) {
			const value = await db
				.prepare("SELECT profile FROM private_balance_accounts WHERE owner_id=? AND id=?")
				.bind(owner, id)
				.first<string>("profile");
			return value ? (JSON.parse(value) as Profile) : null;
		},
		async create(owner, id, name, profile) {
			const json = JSON.stringify(profile);
			const [, match] = await db.batch([
				db
					.prepare(
						"INSERT INTO private_balance_accounts(owner_id,id,display_name,profile,version,family_group) VALUES (?,?,?,?,1,?) ON CONFLICT(id) DO NOTHING",
					)
					.bind(owner, id, name, json, group),
				db
					.prepare(
						"SELECT 1 FROM private_balance_accounts WHERE owner_id=? AND id=? AND display_name=? AND profile=? AND family_group=?",
					)
					.bind(owner, id, name, json, group),
			]);
			return match?.results.length === 1;
		},
		async configure(owner, target, profile) {
			const result = await db
				.prepare(
					`UPDATE private_balance_accounts AS a SET profile=?,family_group=?,version=version+1 WHERE owner_id=? AND id=? AND (family_group IS NULL OR family_group=?) AND version=? AND ${head}=?`,
				)
				.bind(JSON.stringify(profile), group, owner, target.id, group, target.version, target.head)
				.run();
			return result.meta.changes === 1;
		},
		async save(owner, entry, now) {
			const details = JSON.stringify(entry.details);
			const key = `web-${entry.key}`;
			const [, match] = await db.batch([
				db
					.prepare(`INSERT INTO private_balance_records(owner_id,account_id,balance_yen,as_of,recorded_at,idempotency_key,details)
 SELECT a.owner_id,a.id,?,?,?,?,? FROM private_balance_accounts a
 WHERE a.owner_id=? AND a.id=? AND a.family_group=? AND a.version=? AND ${head}=?
 ON CONFLICT(owner_id,idempotency_key) DO NOTHING`)
					.bind(
						entry.yen,
						entry.at,
						now,
						key,
						details,
						owner,
						entry.id,
						group,
						entry.version,
						entry.head,
					),
				db
					.prepare(
						"SELECT 1 FROM private_balance_records WHERE owner_id=? AND idempotency_key=? AND account_id=? AND balance_yen=? AND as_of=? AND details=?",
					)
					.bind(owner, key, entry.id, entry.yen, entry.at, details),
			]);
			return match?.results.length === 1;
		},
	};
}
