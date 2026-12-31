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
}
export function replyTargets(sql: SqlStorage, thread: string, id: string) {
	return sql
		.exec<{ kind: string; local_only: number; month: string | null }>(
			`SELECT p.kind,p.local_only,x.month FROM thread_members t
 JOIN reply_targets p ON p.reply=t.message_id
 JOIN thread_members u ON u.message_id=p.source AND u.thread=t.thread
 JOIN thread_members o ON o.message_id=p.origin AND o.thread=t.thread
 LEFT JOIN monthly_references x ON x.source=p.source
 WHERE t.thread=? AND (t.message_id=? OR t.line_id=?)`,
			thread,
			id,
			id,
		)
		.toArray();
}
