import type { AssetStore } from "../../../application/ports/assets";
import { directSpending, householdDraft } from "../../../domain/assets/household-import";
import { cardName } from "../../../domain/assets/spending";
import type { Account, Profile, Snapshot } from "../../../domain/assets/value";
import { bankScope } from "./balances";
import { rules } from "./memory-rules";

// Alias lookup is restricted to registration. A supplied ID always has to
// match a real card in this family, even for the first statement of a new month.
const uniqueEntries = `NOT EXISTS (
 SELECT 1 FROM family_asset_spending_cards s, json_each(s.entries) e
 WHERE s.group_id=?1 AND s.month=?2 AND s.card_id IS NOT ?7
 AND json_extract(e.value,'$.key','$.day','$.shop','$.yen') IN
 (SELECT json_extract(value,'$.key','$.day','$.shop','$.yen') FROM json_each(?6))
)`;
const noStatement =
	"NOT EXISTS (SELECT 1 FROM family_asset_spending_cards WHERE group_id=?1 AND month=?2)";
const singleStatement =
	"(SELECT count(*) FROM family_asset_spending_cards WHERE group_id=?1 AND month=?2)=1";
const registerCard = `INSERT INTO family_asset_cards(group_id,card_id,alias)
 SELECT ?1,lower(hex(randomblob(16))),?8
 WHERE ((?3=0 AND (?7='new' OR (?7 IS NULL AND ${noStatement})))
 OR (?7 IS NULL AND ${singleStatement} AND EXISTS (
 SELECT 1 FROM family_asset_spending_cards WHERE group_id=?1 AND month=?2 AND version=?3 AND json_array_length(entries)=0)))
 AND NOT EXISTS (SELECT 1 FROM family_asset_cards WHERE group_id=?1 AND alias=?8)
 AND ${uniqueEntries} ON CONFLICT(group_id,alias) DO NOTHING`;
const insertCard = `INSERT INTO family_asset_spending_cards(group_id,month,version,source,complete,entries,card_id)
 SELECT ?1,?2,?3+1,?4,?5,?6,c.card_id FROM family_asset_cards c
 WHERE c.group_id=?1 AND c.alias=?8
 AND (c.card_id=?7 OR ?7='new' OR (?7 IS NULL AND ${noStatement}))
 AND ${uniqueEntries} ON CONFLICT DO NOTHING`;
const updateCard = `UPDATE family_asset_spending_cards
 SET version=?3+1,source=?4,complete=?5,entries=?6,card_id=CASE WHEN source=?4 THEN card_id
 ELSE (SELECT card_id FROM family_asset_cards WHERE group_id=?1 AND alias=?8) END
 WHERE group_id=?1 AND month=?2 AND version=?3
 AND ((?7 IS NULL AND (source=?4 OR json_array_length(entries)=0) AND ${singleStatement})
 OR (card_id=?7 AND source=?4 AND ${uniqueEntries}))`;
const active = "(complete=1 OR json_array_length(entries)>0)";
const head =
	"COALESCE((SELECT max(sequence) FROM private_balance_records r WHERE r.owner_id=a.owner_id AND r.account_id=a.id),0)";
type Row = {
	linked: number;
	observed_at: string | null;
	source_updated_at: string | null;
	account_version: number | null;
	seq: number;
	yen: number;
	at: string;
	details: string | null;
};
function snapshot(row: Row): Snapshot {
	return {
		seq: row.seq,
		...(row.observed_at
			? {
					sync: {
						observed: row.observed_at,
						updated: row.source_updated_at,
						version: row.account_version,
					},
				}
			: {}),
		at: row.at,
		yen: row.yen,
		details: row.details ? JSON.parse(row.details) : null,
	};
}
export function assetStore(db: D1Database, group: string): AssetStore {
	return {
		purposeRules: () => rules(db, group, "purpose"),
		// Only last month is still being synced. Older months keep the account set at the time.
		async household(syncMonth = "") {
			const rows = await db
				.prepare(
					`SELECT h.month,h.version,h.income,h.consumption,h.principal,
 CASE WHEN json_extract(h.proposal,'$.fixed')=1 OR h.month<?2 OR json_extract(h.proposal,'$.scope')=${bankScope}
 THEN json_extract(h.proposal,'$.totals') END AS totals, json_extract(h.proposal,'$.fixed') fixed
 FROM family_asset_household h
 WHERE h.group_id=?1 ORDER BY h.month DESC`,
				)
				.bind(group, syncMonth)
				.all<{
					month: string;
					version: number;
					income: number | null;
					consumption: number | null;
					principal: number | null;
					totals: string | null;
					fixed: number | null;
				}>();
			return rows.results.map(({ totals, fixed, ...row }) => {
				if (!totals) return row;
				const draft = householdDraft(JSON.parse(totals));
				return { ...row, direct: directSpending(draft), ...(fixed ? {} : { draft }) };
			});
		},
		async saveHousehold(row, syncMonth = "") {
			const result = await db
				.prepare(`INSERT INTO family_asset_household(group_id,month,version,income,consumption,principal)
 SELECT ?1,?2,?3+1,?4,?5,?6 WHERE COALESCE((SELECT version FROM family_asset_household WHERE group_id=?1 AND month=?2),0)=?3 AND (?8=0 OR ?3>0)
 ON CONFLICT(group_id,month) DO UPDATE SET version=excluded.version,income=excluded.income,consumption=excluded.consumption,principal=CASE WHEN ?7 THEN excluded.principal ELSE family_asset_household.principal END,
 proposal=CASE WHEN ?8 OR json_extract(proposal,'$.fixed')=1 THEN json_set(proposal,'$.fixed',1) END
 WHERE NOT ?8 OR (proposal IS NOT NULL AND (?2<?9 OR json_extract(proposal,'$.scope')=${bankScope}) AND json_extract(proposal,'$.fixed') IS NULL)`)
				.bind(
					group,
					row.month,
					row.version,
					row.income,
					row.consumption,
					row.principal ?? null,
					Number(row.principal !== undefined),
					Number(row.fromBank === true),
					syncMonth,
				)
				.run();
			return result.meta.changes === 1;
		},
		async spendingSummary(from, to, scope = "comparison") {
			// Only an explicit review can read partial months. Keep ties in CSV order.
			const rows = await db
				.prepare(`SELECT month,card_id AS cardId,source,complete,(
 SELECT json_group_array(json_patch(json_object('shop',shop,'yen',yen,'count',uses,'refund',refund),json_object('necessary',necessary)))
 FROM (SELECT json_extract(value,'$.shop') shop,sum(json_extract(value,'$.yen')) yen,
 sum(json_extract(value,'$.yen')>0) uses,max(json_extract(value,'$.yen')<0) refund,max(json_extract(value,'$.necessary')) necessary
 FROM json_each(s.entries) GROUP BY shop ORDER BY min(key))) totals
 FROM family_asset_spending_cards s WHERE group_id=?1 AND month BETWEEN ?2 AND ?3 AND ${active}
 AND (?4 OR (SELECT count(DISTINCT month)=4 AND count(*)=4*count(DISTINCT card_id) AND min(complete)=1
 FROM family_asset_spending_cards WHERE group_id=?1 AND month BETWEEN ?2 AND ?3 AND ${active})) ORDER BY month,card_id`)
				.bind(group, from, to, Number(scope === "available"))
				.all<{ month: string; cardId: string; source: string; complete: number; totals: string }>();
			return rows.results.map((r) => ({
				...r,
				complete: r.complete === 1,
				totals: JSON.parse(r.totals),
			}));
		},
		async spending(from, to) {
			const rows = await db
				.prepare(
					"SELECT month,card_id AS cardId,source,complete,entries,version FROM family_asset_spending_cards WHERE group_id=? AND month BETWEEN ? AND ? ORDER BY month,card_id",
				)
				.bind(group, from, to)
				.all<{
					month: string;
					version: number;
					cardId: string;
					source: string;
					complete: number;
					entries: string;
				}>();
			return rows.results.map((r) => ({
				...r,
				complete: r.complete === 1,
				entries: JSON.parse(r.entries),
			}));
		},
		async saveSpending(s) {
			const values = [
				group,
				s.month,
				s.version,
				s.source,
				Number(s.complete),
				JSON.stringify(s.entries),
				s.cardId ?? null,
				cardName(s.source),
			];
			const save = db.prepare(s.version === 0 ? insertCard : updateCard).bind(...values);
			if (s.cardId && s.cardId !== "new") return (await save.run()).meta.changes === 1;
			const [, result] = await db.batch([db.prepare(registerCard).bind(...values), save] as const);
			return result?.meta.changes === 1;
		},
		async funds() {
			const row = await db
				.prepare("SELECT version, goals FROM family_asset_funds WHERE group_id=?")
				.bind(group)
				.first<{ version: number; goals: string }>();
			return row
				? { version: row.version, goals: JSON.parse(row.goals) }
				: { version: 0, goals: [] };
		},
		async saveFunds({ version, goals }, targets) {
			const result = await db
				.prepare(`INSERT INTO family_asset_funds(group_id,version,goals)
 SELECT ?1,?2+1,?3 WHERE COALESCE((SELECT version FROM family_asset_funds WHERE group_id=?1),0)=?2
 AND NOT EXISTS(SELECT 1 FROM json_each(?4) x
 LEFT JOIN private_balance_accounts a ON a.id=json_extract(x.value,'$.id') AND a.family_group=?1
 WHERE a.id IS NULL OR a.version<>json_extract(x.value,'$.version') OR ${head}<>json_extract(x.value,'$.head'))
 ON CONFLICT(group_id) DO UPDATE SET version=excluded.version,goals=excluded.goals`)
				.bind(group, version, JSON.stringify(goals), JSON.stringify(targets))
				.run();
			return result.meta.changes === 1;
		},
		async settings() {
			const row = await db
				.prepare(
					"SELECT version,target_yen yen,target_month month,report,weekly FROM family_asset_settings WHERE group_id=?",
				)
				.bind(group)
				.first<{
					version: number;
					yen: number | null;
					month: string | null;
					report: number;
					weekly: number;
				}>();
			return {
				version: row?.version ?? 0,
				weekly: row?.weekly === 1,
				report: row?.report === 1,
				goal: row?.yen && row.month ? { yen: row.yen, month: row.month } : null,
			};
		},
		async saveSettings({ version, goal, report, weekly }) {
			const values = [
				goal?.yen ?? null,
				goal?.month ?? null,
				Number(report),
				Number(report && weekly),
				group,
			];
			const stmt =
				version === 0
					? db
							.prepare(
								"INSERT INTO family_asset_settings(target_yen,target_month,report,weekly,group_id,version) VALUES (?,?,?,?,?,1) ON CONFLICT(group_id) DO NOTHING",
							)
							.bind(...values)
					: db
							.prepare(
								"UPDATE family_asset_settings SET target_yen=?,target_month=?,report=?,weekly=?,version=version+1 WHERE group_id=? AND version=?",
							)
							.bind(...values, version);
			return (await stmt.run()).meta.changes === 1;
		},
		async accounts(now, scope) {
			const rows = await db
				.prepare(`WITH visible AS (
 SELECT * FROM private_balance_accounts WHERE family_group=?
 ), ranked AS (
 SELECT account_id,sequence seq,balance_yen yen,as_of at,details,CASE WHEN source='moneytree' THEN observed_at END observed_at,source_updated_at,account_version,
 row_number() OVER (PARTITION BY account_id ORDER BY as_of DESC,sequence DESC) pos
  ,row_number() OVER (PARTITION BY account_id,strftime('%Y-%m',as_of,'+9 hours') ORDER BY as_of DESC,sequence DESC) month_pos FROM private_balance_records WHERE as_of<=? AND account_id IN (SELECT id FROM visible))
 SELECT a.id,a.display_name name,a.profile,a.version,${head} head,r.seq,r.yen,r.at,r.details,r.observed_at,r.source_updated_at,r.account_version,
 json_type(a.moneytree,'$.moneytree_account_id')='integer' linked
 FROM visible a LEFT JOIN ranked r ON a.id=r.account_id AND (r.month_pos=1 OR (?3 AND (r.pos<=100 OR
 (r.observed_at<=?2 AND date(r.observed_at,'+9 hours')>=date(?2,'+9 hours','-13 days') AND strftime('%w',r.observed_at,'+9 hours')='0'))))
 ORDER BY a.display_name,a.id,r.pos`)
				.bind(group, now, Number(scope !== "monthly"))
				.all<
					Row & {
						id: string;
						name: string;
						profile: string;
						version: number;
						head: number;
					}
				>();
			const result = new Map<string, Account>();
			for (const r of rows.results) {
				const account: Account = result.get(r.id) ?? {
					id: r.id,
					...(r.linked ? { linked: true } : {}),
					name: r.name,
					profile: JSON.parse(r.profile),
					version: r.version,
					head: r.head,
					history: [],
				};
				if (r.seq) account.history.push(snapshot(r));
				result.set(r.id, account);
			}
			return [...result.values()];
		},
		async profile(id) {
			const value = await db
				.prepare("SELECT profile FROM private_balance_accounts WHERE family_group=? AND id=?")
				.bind(group, id)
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
		async configure(target, profile) {
			const result = await db
				.prepare(
					`UPDATE private_balance_accounts AS a SET profile=?,version=version+1 WHERE family_group=? AND id=? AND version=? AND ${head}=?`,
				)
				.bind(JSON.stringify(profile), group, target.id, target.version, target.head)
				.run();
			return result.meta.changes === 1;
		},
		async save(entry, now) {
			const details = JSON.stringify(entry.details);
			const key = `web-${entry.key}`;
			const [, match] = await db.batch([
				db
					.prepare(`INSERT INTO private_balance_records(owner_id,account_id,balance_yen,as_of,recorded_at,idempotency_key,details)
 SELECT a.owner_id,a.id,?,?,?,?,? FROM private_balance_accounts a
 WHERE a.id=? AND a.family_group=? AND a.version=? AND ${head}=?
 ON CONFLICT(owner_id,idempotency_key) DO NOTHING`)
					.bind(entry.yen, entry.at, now, key, details, entry.id, group, entry.version, entry.head),
				db
					.prepare(
						"SELECT 1 FROM private_balance_records r JOIN private_balance_accounts a ON a.id=r.account_id AND a.owner_id=r.owner_id WHERE a.family_group=? AND r.idempotency_key=? AND r.account_id=? AND r.balance_yen=? AND r.as_of=? AND r.details=?",
					)
					.bind(group, key, entry.id, entry.yen, entry.at, details),
			]);
			return match?.results.length === 1;
		},
	};
}
