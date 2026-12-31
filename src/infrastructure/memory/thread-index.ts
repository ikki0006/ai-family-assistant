// Only references. Removing a Sessions message (including unsend and reset)
// also removes its memberships and reply anchors.
import { rawLifetime } from "../../domain/threads/thread";
import { importThreads, installOnce } from "./schema-steps";
import { ThreadRepository } from "./thread-repository";
export class ThreadIndex extends ThreadRepository {
	constructor(sql: SqlStorage) {
		super(sql);
		sql.exec("CREATE TABLE IF NOT EXISTS decision_scans(at INTEGER NOT NULL)");
		sql.exec(
			"CREATE TABLE IF NOT EXISTS thread_members(message_id TEXT PRIMARY KEY REFERENCES family_messages(id) ON DELETE CASCADE, thread TEXT NOT NULL, line_id TEXT UNIQUE, question_id TEXT UNIQUE)",
		);
		sql.exec("CREATE INDEX IF NOT EXISTS thread_by_topic ON thread_members(thread)");
		importThreads(sql);
		sql.exec(
			"CREATE TABLE IF NOT EXISTS collection_notices(message_id TEXT PRIMARY KEY REFERENCES thread_members(message_id) ON DELETE CASCADE, day TEXT NOT NULL)",
		);
		sql.exec(
			"CREATE TABLE IF NOT EXISTS notice_targets(message_id TEXT NOT NULL REFERENCES thread_members(message_id) ON DELETE CASCADE,position INTEGER NOT NULL,kind TEXT NOT NULL,day TEXT NOT NULL,PRIMARY KEY(message_id,position))",
		);
		installOnce(sql, "notice-targets-v1", () => {
			const legacy = "SELECT message_id,0,'get_garbage_schedule',day FROM collection_notices";
			sql.exec(`INSERT OR IGNORE INTO notice_targets ${legacy}`);
			if (
				sql.exec(`SELECT * FROM (${legacy} EXCEPT SELECT * FROM notice_targets) LIMIT 1`).toArray()
					.length
			)
				return "thread_migration_mismatch";
		});
		sql.exec(
			"CREATE TABLE IF NOT EXISTS proposal_questions(message_id TEXT PRIMARY KEY REFERENCES thread_members(message_id) ON DELETE CASCADE)",
		);
	}
	assign(latest: string, thread: string, originals: { id: string }[] = []) {
		for (const original of originals) if (!this.anchor(original.id)) this.link(original.id, thread);
		this.link(latest, thread);
	}
	private markProposal(id: string) {
		this.sql.exec(
			"INSERT OR IGNORE INTO proposal_questions(message_id) SELECT message_id FROM thread_members WHERE message_id=?",
			id,
		);
	}
	needsApproval(thread: string) {
		return !!this.sql
			.exec(
				"SELECT 1 FROM proposal_questions JOIN thread_members USING(message_id) WHERE thread=? LIMIT 1",
				thread,
			)
			.toArray().length;
	}
	reserveScan(now: number) {
		this.sql.exec("DELETE FROM decision_scans WHERE at<=?", now - 60000);
		if (this.sql.exec("SELECT at FROM decision_scans LIMIT 10").toArray().length >= 10)
			return false;
		this.sql.exec("INSERT INTO decision_scans VALUES(?)", now);
		return true;
	}
	link(id: string, thread: string, lineId?: string, questionId?: string, proposal = false) {
		const inserted = this.sql.exec(
			"INSERT OR IGNORE INTO thread_members SELECT id,?,?,? FROM family_messages WHERE id=?",
			thread,
			lineId ?? null,
			questionId ?? null,
			id,
		);
		if (inserted.rowsWritten) this.attach(id, thread);
		if (proposal) this.markProposal(id);
	}
	linkNotice(lineId: string, day: string, sources: readonly string[]) {
		for (const [position, kind] of sources.entries()) {
			this.sql.exec(
				"INSERT OR IGNORE INTO notice_targets SELECT message_id,?,?,? FROM thread_members WHERE message_id=? AND line_id=?",
				position,
				kind,
				day,
				`push:${lineId}`,
				lineId,
			);
		}
	}
	onlyNotice(thread: string) {
		return !!this.sql
			.exec(
				"SELECT 1 FROM thread_members t JOIN notice_targets n USING(message_id) WHERE t.thread=? AND NOT EXISTS(SELECT 1 FROM thread_members u WHERE u.thread=t.thread AND u.message_id!=t.message_id)",
				thread,
			)
			.toArray().length;
	}
	noticeTargets(thread: string, quote: string, now: number) {
		return this.sql
			.exec<{ kind: string; day: string }>(
				`SELECT n.kind,n.day FROM notice_targets n JOIN thread_members t USING(message_id)
 JOIN family_messages m ON m.id=n.message_id WHERE t.thread=? AND (t.line_id=? OR t.message_id=?) AND m.at>? AND m.at<=? ORDER BY n.position`,
				thread,
				quote,
				quote,
				now - rawLifetime,
				now,
			)
			.toArray();
	}
	collectionDay(thread: string, quote: string, now: number) {
		return this.noticeTargets(thread, quote, now).find((r) => r.kind === "get_garbage_schedule")
			?.day;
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
	// Resolve a LINE quote, outstanding question or internal button anchor to its actual request.
	requestForReply(thread: string, quote?: string, question?: string) {
		return this.sql
			.exec<{ id: string }>(
				`SELECT m.id FROM thread_members a JOIN family_messages m ON m.event_id=substr(a.message_id,8)
             JOIN thread_members u ON u.message_id=m.id AND u.thread=a.thread
             WHERE a.thread=? AND a.message_id LIKE 'answer:%' AND m.role='user'
             AND (a.message_id=? OR a.line_id=? OR a.question_id=?) LIMIT 1`,
				thread,
				quote ?? null,
				quote ?? null,
				question ?? null,
			)
			.toArray()[0]?.id;
	}
	replyThread(userId: string, replyId: string) {
		return this.sql
			.exec<{ thread: string }>(
				`SELECT t.thread FROM family_messages m
			 JOIN thread_members t ON t.message_id=m.id
			 JOIN thread_members a ON a.thread=t.thread AND a.message_id='answer:' || m.event_id
			 WHERE m.id=? AND a.message_id=?`,
				userId,
				replyId,
			)
			.toArray()[0]?.thread;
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
	rows(thread: string, before: number, limit: number) {
		return this.sql
			.exec<{ id: string; day: string; at: number; role: "user" | "assistant" }>(
				"SELECT id,day,at,role FROM family_messages JOIN thread_members ON message_id=id WHERE thread=? AND at<=? ORDER BY at DESC,family_messages.rowid DESC LIMIT ?",
				thread,
				before,
				limit,
			)
			.toArray()
			.reverse();
	}
}
