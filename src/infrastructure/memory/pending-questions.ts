import { installOnce } from "./schema-steps";

type Question = {
	improvement: number;
	id: string;
	owner: string;
	text: string;
	created: number;
	expires: number;
	attempts: number;
};
export class PendingQuestions {
	static readonly ttl = 10 * 60000;
	constructor(private readonly sql: SqlStorage) {
		sql.exec(
			"CREATE TABLE IF NOT EXISTS pending_questions (owner TEXT PRIMARY KEY,id TEXT NOT NULL,text TEXT NOT NULL,created INTEGER NOT NULL,expires INTEGER NOT NULL,attempts INTEGER NOT NULL)",
		);
		installOnce(sql, "pending-improvement", () => {
			if (
				!sql
					.exec("SELECT 1 FROM pragma_table_info('pending_questions') WHERE name='improvement'")
					.toArray().length
			)
				sql.exec("ALTER TABLE pending_questions ADD COLUMN improvement INTEGER NOT NULL DEFAULT 0");
			return undefined;
		});
	}
	set(owner: string, text: string, now: number, improvement = false) {
		this.prune(now);
		const id = crypto.randomUUID();
		this.sql.exec(
			"INSERT OR REPLACE INTO pending_questions (owner,id,text,created,expires,attempts,improvement) VALUES (?,?,?,?,?,0,?)",
			owner,
			id,
			text.slice(0, 2000),
			now,
			now + PendingQuestions.ttl,
			Number(improvement),
		);
		return id;
	}
	get(id: string, now: number): Question | undefined {
		return this.sql
			.exec<Question>("SELECT * FROM pending_questions WHERE id=? AND expires>?", id, now)
			.toArray()[0];
	}
	// Unlike candidate(), this does not consume an attempt or select someone else's question.
	hasActive(owner: string, now: number) {
		return !!this.sql
			.exec("SELECT 1 FROM pending_questions WHERE owner=? AND expires>?", owner, now)
			.toArray().length;
	}
	candidate(occurredAt: number, now: number, improvementOnly = false): Question | undefined {
		this.prune(now);
		return this.sql
			.exec<Question>(
				"UPDATE pending_questions SET attempts=attempts+1 WHERE created<=? AND attempts<5 AND (?=0 OR improvement=1) AND (SELECT COUNT(*) FROM pending_questions)=1 RETURNING *",
				occurredAt,
				Number(improvementOnly),
			)
			.toArray()[0];
	}
	remove(owner: string) {
		this.sql.exec("DELETE FROM pending_questions WHERE owner=?", owner);
	}
	prune(now: number) {
		this.sql.exec("DELETE FROM pending_questions WHERE expires<=?", now);
	}
	clear() {
		this.sql.exec("DELETE FROM pending_questions");
	}
}
