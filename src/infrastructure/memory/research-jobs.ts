import {
	type ResearchJob,
	type ResearchPlan,
	nextRun,
	validPlan,
} from "../../domain/jobs/research";

export class ResearchJobs {
	history(id: string) {
		return this.sql
			.exec<{ at: number; outcome: "reported" | "quiet" | "retry" | "failed" }>(
				"SELECT at,outcome FROM research_runs WHERE job=? ORDER BY version DESC LIMIT 10",
				id,
			)
			.toArray();
	}
	related(job: ResearchJob) {
		return this.sql
			.exec<{ goal: string; checked: number; last: string }>(
				`SELECT goal,checked,last FROM research_jobs
 WHERE thread=? AND id<>? AND checked IS NOT NULL AND status IN ('scheduled','completed')
 ORDER BY checked DESC LIMIT 3`,
				job.thread,
				job.id,
			)
			.toArray();
	}
	current(job: ResearchJob) {
		return (
			this.sql
				.exec(
					"SELECT 1 FROM research_jobs WHERE id=? AND version=? AND status='running'",
					job.id,
					job.version,
				)
				.toArray().length === 1
		);
	}
	constructor(private sql: SqlStorage) {
		sql.exec(`CREATE TABLE IF NOT EXISTS research_jobs(
 id TEXT PRIMARY KEY, thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
 source TEXT UNIQUE REFERENCES thread_sources(message_id) ON DELETE CASCADE,
 goal TEXT NOT NULL, query TEXT NOT NULL, due INTEGER NOT NULL, remaining INTEGER NOT NULL,
 status TEXT NOT NULL DEFAULT 'scheduled', version INTEGER NOT NULL DEFAULT 1,
 attempts INTEGER NOT NULL DEFAULT 0, available INTEGER NOT NULL,
 last TEXT NOT NULL DEFAULT '', checked INTEGER, pending TEXT)`);
		if (
			!sql
				.exec("SELECT 1 FROM pragma_table_info('research_jobs') WHERE name='extra_query'")
				.toArray().length
		)
			sql.exec("ALTER TABLE research_jobs ADD COLUMN extra_query TEXT");
		sql.exec("CREATE INDEX IF NOT EXISTS research_due ON research_jobs(status,available)");
		sql.exec(
			"CREATE TABLE IF NOT EXISTS research_runs(job TEXT NOT NULL REFERENCES research_jobs(id) ON DELETE CASCADE,version INTEGER NOT NULL,at INTEGER NOT NULL,outcome TEXT NOT NULL, PRIMARY KEY(job,version))",
		);
		sql.exec(
			"CREATE TABLE IF NOT EXISTS research_keys(request_key TEXT PRIMARY KEY,request TEXT NOT NULL,job TEXT NOT NULL REFERENCES research_jobs(id) ON DELETE CASCADE)",
		);
		sql.exec(
			"CREATE TABLE IF NOT EXISTS research_deleted_keys(digest TEXT PRIMARY KEY,removed INTEGER NOT NULL)",
		);
		sql.exec(
			"CREATE TRIGGER IF NOT EXISTS research_deleted AFTER DELETE ON research_keys BEGIN INSERT OR REPLACE INTO research_deleted_keys VALUES(OLD.request_key,unixepoch()); END",
		);
		sql.exec(
			"CREATE TRIGGER IF NOT EXISTS research_created AFTER INSERT ON research_jobs BEGIN UPDATE threads SET version=version+1 WHERE id=NEW.thread; END",
		);
		// Record only committed transitions, including lease recovery after an interrupted execution.
		sql.exec(`CREATE TRIGGER IF NOT EXISTS research_run AFTER UPDATE ON research_jobs
WHEN OLD.status='running' AND NEW.version>OLD.version AND NEW.status!='cancelled'
BEGIN
INSERT INTO research_runs VALUES(NEW.id,NEW.version,
CASE WHEN NEW.attempts=0 THEN NEW.checked ELSE unixepoch()*1000 END,
CASE WHEN NEW.status='failed' THEN 'failed' WHEN NEW.attempts>0 THEN 'retry'
WHEN OLD.pending IS NOT NULL THEN 'reported' ELSE 'quiet' END);
END`);
	}
	create(thread: string, source: string, plan: ResearchPlan, now: number) {
		if (!validPlan(plan, now)) return "開始日時を未来の日本時間で指定し直してください。";
		const due = Date.parse(plan.at);
		const result = this.sql.exec(
			`INSERT OR IGNORE INTO research_jobs(id,thread,source,goal,query,extra_query,due,remaining,available)
 SELECT ?,thread,message_id,?,?,?,?,?,? FROM thread_sources WHERE thread=? AND message_id=? AND
 (SELECT count(*) FROM research_jobs WHERE status IN ('scheduled','running'))<10`,
			crypto.randomUUID(),
			plan.goal,
			plan.query,
			plan.extraQuery ?? null,
			due,
			plan.days,
			due,
			thread,
			source,
		);
		return result.rowsWritten
			? "調査を予約しました。結果はこのグループにお送りします。"
			: "登録できませんでした。元の発言と予約件数（上限10件）を確認してください。";
	}
	// The DO wraps registration and the topic creation in one SQLite transaction.
	register(key: string, thread: string | undefined, plan: ResearchPlan, now: number) {
		if (this.sql.exec("SELECT 1 FROM research_deleted_keys WHERE digest=?", key).toArray().length)
			throw new Error("Deleted request");
		const request = JSON.stringify([
			thread,
			plan.goal,
			plan.query,
			plan.at,
			plan.days,
			...(plan.extraQuery ? [plan.extraQuery] : []),
		]);
		const existing = this.sql
			.exec<{ id: string; thread: string; request: string }>(
				"SELECT j.id,j.thread,k.request FROM research_keys k JOIN research_jobs j ON j.id=k.job WHERE k.request_key=?",
				key,
			)
			.toArray()[0];
		if (existing) {
			if (existing.request !== request) throw new Error("Conflicting key");
			return { id: existing.id, thread: existing.thread };
		}
		if (!validPlan(plan, now)) throw new Error("Invalid time");
		const topic = thread ?? crypto.randomUUID();
		if (!thread)
			this.sql.exec(
				"INSERT INTO threads(id,title,created_at,last_message_at)VALUES(?,?,?,?)",
				topic,
				plan.goal.slice(0, 40),
				now,
				now,
			);
		const due = Date.parse(plan.at);
		const id = crypto.randomUUID();
		const created = this.sql.exec(
			`INSERT INTO research_jobs(id,thread,goal,query,extra_query,due,remaining,available)
 SELECT ?,id,?,?,?,?,?,? FROM threads WHERE id=? AND
 (SELECT count(*) FROM research_jobs WHERE status IN ('scheduled','running'))<10`,
			id,
			plan.goal,
			plan.query,
			plan.extraQuery ?? null,
			due,
			plan.days,
			due,
			topic,
		);
		if (!created.rowsWritten) throw new Error("Unavailable");
		this.sql.exec("INSERT INTO research_keys VALUES(?,?,?)", key, request, id);
		return { id, thread: topic };
	}
	list(thread?: string) {
		return this.sql
			.exec<ResearchJob>(
				`SELECT * FROM research_jobs WHERE (? IS NULL OR thread=?) ORDER BY status IN ('scheduled','running') DESC,due DESC LIMIT 30`,
				thread ?? null,
				thread ?? null,
			)
			.toArray();
	}
	cancel(id: string, version: number) {
		return (
			this.sql.exec(
				"UPDATE research_jobs SET status='cancelled',version=version+1,pending=NULL WHERE id=? AND version=? AND status IN ('scheduled','running')",
				id,
				version,
			).rowsWritten > 0
		);
	}
	due(now: number) {
		this.sql.exec("DELETE FROM research_deleted_keys WHERE removed < unixepoch()-2592000");
		this.sql.exec(
			"UPDATE research_jobs SET status='failed',version=version+1 WHERE status='running' AND available<=? AND attempts>=3",
			now,
		);
		return this.sql
			.exec<{ id: string; version: number }>(
				"SELECT id,version FROM research_jobs WHERE status IN ('scheduled','running') AND available<=? ORDER BY available LIMIT 10",
				now,
			)
			.toArray();
	}
	claim(id: string, version: number, now: number) {
		return this.sql
			.exec<ResearchJob>(
				`UPDATE research_jobs SET status='running',available=?,attempts=attempts+1,version=version+1
 WHERE id=? AND version=? AND available<=? AND attempts<3 AND status IN ('scheduled','running') RETURNING *`,
				now + 300000,
				id,
				version,
				now,
			)
			.toArray()[0];
	}
	stage(job: ResearchJob, text: string) {
		return (
			this.sql.exec(
				"UPDATE research_jobs SET pending=? WHERE id=? AND version=? AND status='running'",
				text,
				job.id,
				job.version,
			).rowsWritten > 0
		);
	}
	finish(job: ResearchJob, summary: string, now: number) {
		const { due, remaining } = nextRun(job, now);
		this.sql.exec(
			`UPDATE research_jobs SET status=?,remaining=?,due=?,available=?,attempts=0,last=?,checked=?,pending=NULL,version=version+1
 WHERE id=? AND version=?`,
			remaining ? "scheduled" : "completed",
			remaining,
			remaining ? due : job.due,
			due,
			summary,
			now,
			job.id,
			job.version,
		);
	}
	fail(job: ResearchJob, now: number) {
		this.sql.exec(
			"UPDATE research_jobs SET status=?,available=?,version=version+1 WHERE id=? AND version=?",
			job.attempts >= 3 ? "failed" : "scheduled",
			now + 300000,
			job.id,
			job.version,
		);
	}
}
