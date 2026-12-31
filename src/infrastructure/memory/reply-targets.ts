import type { PriorItem } from "../../domain/threads/delivered-order";
import { installOnce } from "./schema-steps";

// Store a pointer to a verified read, never its output or permission to repeat an operation.
const prior = `SELECT a.id AS reply,m.id AS source,x.origin,x.view AS kind
 FROM monthly_references x JOIN turn_reviews r ON r.source=x.source
 JOIN family_messages m ON m.id=x.source AND m.role='user'
 JOIN family_messages a ON a.id='answer:'||m.event_id AND a.role='assistant'
 JOIN thread_members u ON u.message_id=m.id
 JOIN thread_members t ON t.message_id=a.id AND t.thread=u.thread
 JOIN thread_members o ON o.message_id=x.origin AND o.thread=t.thread
 WHERE r.delivery='accepted' AND r.asset_result IN ('available','limited','empty')
 AND x.view IN ('household','spending')`;

export function installTargets(sql: SqlStorage) {
	sql.exec(`CREATE TABLE IF NOT EXISTS reply_targets(
 reply TEXT NOT NULL REFERENCES thread_members(message_id) ON DELETE CASCADE,
 source TEXT NOT NULL REFERENCES turn_reviews(source) ON DELETE CASCADE,
 origin TEXT NOT NULL REFERENCES thread_members(message_id) ON DELETE CASCADE,
 kind TEXT NOT NULL, local_only INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(reply,kind))`);
	sql.exec(`CREATE TABLE IF NOT EXISTS reply_items(
 reply TEXT NOT NULL, kind TEXT NOT NULL, position INTEGER NOT NULL,
 item TEXT NOT NULL, version INTEGER NOT NULL, PRIMARY KEY(reply,kind,position),
 FOREIGN KEY(reply,kind) REFERENCES reply_targets(reply,kind) ON DELETE CASCADE)`);
	installOnce(sql, "delivered-targets-v1", () => {
		sql.exec(`INSERT OR IGNORE INTO reply_targets(reply,source,origin,kind) ${prior}`);
		if (
			sql
				.exec(
					`SELECT * FROM (${prior} EXCEPT SELECT reply,source,origin,kind FROM reply_targets) LIMIT 1`,
				)
				.toArray().length
		)
			return "thread_migration_mismatch";
	});
}

export function recordTargets(
	sql: SqlStorage,
	reply: string,
	source: string,
	reads: ReadonlySet<string>,
	local: boolean,
	items: PriorItem[] = [],
) {
	sql.exec(
		`INSERT OR IGNORE INTO reply_targets(reply,source,origin,kind,local_only)
 SELECT reply,source,origin,kind,? FROM (${prior} AND m.id=? AND a.id=?)`,
		Number(local),
		source,
		reply,
	);
	for (const kind of reads)
		sql.exec(
			`INSERT OR IGNORE INTO reply_targets(reply,source,origin,kind,local_only)
 SELECT ?,source,source,?,? FROM turn_reviews WHERE source=? AND delivery='accepted'`,
			reply,
			kind,
			Number(local),
			source,
		);
	if (items.length)
		sql.exec(
			`INSERT OR IGNORE INTO reply_items(reply,kind,position,item,version)
 SELECT p.reply,p.kind,value->>'position',value->>'id',value->>'version' FROM reply_targets p,json_each(?)
 WHERE p.reply=? AND p.source=? AND p.kind='list_collections'`,
			JSON.stringify(items),
			reply,
			source,
		);
}
const targetJoins = ` JOIN reply_targets p ON p.reply=t.message_id
 JOIN thread_members u ON u.message_id=p.source AND u.thread=t.thread
 JOIN thread_members o ON o.message_id=p.origin AND o.thread=t.thread
 LEFT JOIN monthly_references x ON x.source=p.source
`;
export function orderedItems(sql: SqlStorage, thread: string, id?: string) {
	return sql
		.exec<{ position: number; id: string; version: number }>(
			`WITH valid AS (SELECT p.reply,a.at FROM thread_members t ${targetJoins}
 JOIN family_messages a ON a.id=p.reply
 WHERE t.thread=? AND (? IS NULL OR t.message_id=? OR t.line_id=?) AND p.kind='list_collections'
 AND EXISTS(SELECT 1 FROM reply_items i WHERE i.reply=p.reply AND i.kind=p.kind))
 SELECT position,item AS id,version FROM reply_items
 WHERE kind='list_collections' AND reply=(SELECT min(reply) FROM valid WHERE at=(SELECT MAX(at) FROM valid) HAVING count(*)=1)
 ORDER BY position`,
			thread,
			id ?? null,
			id ?? null,
			id ?? null,
		)
		.toArray();
}
export function replyTargets(sql: SqlStorage, thread: string, id: string) {
	return sql
		.exec<{ kind: string; local_only: number; month: string | null }>(
			`SELECT p.kind,p.local_only,x.month FROM thread_members t
 ${targetJoins} WHERE t.thread=? AND (t.message_id=? OR t.line_id=?)`,
			thread,
			id,
			id,
		)
		.toArray();
}

// Only expose labels for verified sources on this page. No identifiers leave the store.
export function pageSources(sql: SqlStorage, thread: string, ids: string[]) {
	const sources = new Map<string, string[]>();
	if (!ids.length) return sources;
	const names = new Map([
		["spending", "カード利用"],
		["household", "家計"],
		["list_tasks", "タスク"],
		["list_collections", "共有リスト"],
		["list_reminders", "通知"],
		["get_garbage_schedule", "ごみ・資源"],
	]);
	for (const { reply, kind, month } of sql.exec<{
		reply: string;
		kind: string;
		month: string | null;
	}>(
		`SELECT p.reply,p.kind,x.month FROM thread_members t ${targetJoins}
		WHERE t.thread=? AND t.message_id IN (SELECT value FROM json_each(?)) ORDER BY p.kind`,
		thread,
		JSON.stringify(ids),
	)) {
		const name = names.get(kind);
		if (!name) continue;
		const label =
			month && (kind === "spending" || kind === "household") ? `${name}（${month}）` : name;
		sources.set(reply, [...(sources.get(reply) ?? []), label]);
	}
	return sources;
}
