// Only references. Removing a Sessions message (including unsend and reset)
// also removes its memberships and reply anchors.
export class ThreadIndex {
	constructor(private readonly sql: SqlStorage) {
		sql.exec("CREATE TABLE IF NOT EXISTS decision_scans(at INTEGER NOT NULL)");
		sql.exec(
			"CREATE TABLE IF NOT EXISTS thread_members(message_id TEXT PRIMARY KEY REFERENCES family_messages(id) ON DELETE CASCADE, thread TEXT NOT NULL, line_id TEXT UNIQUE, question_id TEXT UNIQUE)",
		);
		sql.exec("CREATE INDEX IF NOT EXISTS thread_by_topic ON thread_members(thread)");
	}
	reserveScan(now: number) {
		this.sql.exec("DELETE FROM decision_scans WHERE at<=?", now - 60000);
		if (this.sql.exec("SELECT at FROM decision_scans LIMIT 4").toArray().length >= 4) return false;
		this.sql.exec("INSERT INTO decision_scans VALUES(?)", now);
		return true;
	}
	link(id: string, thread: string, lineId?: string, questionId?: string) {
		this.sql.exec(
			"INSERT OR IGNORE INTO thread_members SELECT id,?,?,? FROM family_messages WHERE id=?",
			thread,
			lineId ?? null,
			questionId ?? null,
			id,
		);
	}
	questionFor(quote: string) {
		return this.sql
			.exec<{ question_id: string | null }>(
				"SELECT question_id FROM thread_members WHERE line_id=? OR message_id=? LIMIT 1",
				quote,
				quote,
			)
			.toArray()[0]?.question_id;
	}
	anchor(quote?: string, question?: string) {
		if (!quote && !question) return;
		return this.sql
			.exec<{ thread: string }>(
				"SELECT thread FROM thread_members WHERE line_id=? OR message_id=? OR question_id=? LIMIT 1",
				quote ?? null,
				quote ?? null,
				question ?? null,
			)
			.toArray()[0]?.thread;
	}
	recent(before: number) {
		return this.sql
			.exec<{ thread: string }>(
				"SELECT thread FROM thread_members JOIN family_messages ON message_id=id WHERE at<=? GROUP BY thread ORDER BY max(at) DESC,thread LIMIT 5",
				before,
			)
			.toArray()
			.map((r) => r.thread);
	}
	rows(thread: string, before: number, limit: number) {
		return this.sql
			.exec<{ id: string; day: string; at: number; role: "user" | "assistant" }>(
				"SELECT id,day,at,role FROM family_messages JOIN thread_members ON message_id=id WHERE thread=? AND at<=? ORDER BY at DESC,id DESC LIMIT ?",
				thread,
				before,
				limit,
			)
			.toArray()
			.reverse();
	}
}
