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
	constructor(private sql: SqlStorage) {
		sql.exec(`CREATE TABLE IF NOT EXISTS research_jobs(
 id TEXT PRIMARY KEY, thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
 source TEXT UNIQUE REFERENCES thread_sources(message_id) ON DELETE CASCADE,
 goal TEXT NOT NULL, query TEXT NOT NULL, due INTEGER NOT NULL, remaining INTEGER NOT NULL,
 status TEXT NOT NULL DEFAULT 'scheduled', version INTEGER NOT NULL DEFAULT 1,
 attempts INTEGER NOT NULL DEFAULT 0, available INTEGER NOT NULL,
 last TEXT NOT NULL DEFAULT '', checked INTEGER, pending TEXT)`);
		sql.exec("CREATE INDEX IF NOT EXISTS research_due ON research_jobs(status,available)");
		sql.exec(
			"CREATE TABLE IF NOT EXISTS research_runs(job TEXT NOT NULL REFERENCES research_jobs(id) ON DELETE CASCADE,version INTEGER NOT NULL,at INTEGER NOT NULL,outcome TEXT NOT NULL, PRIMARY KEY(job,version))",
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
			`INSERT OR IGNORE INTO research_jobs(id,thread,source,goal,query,due,remaining,available)
 SELECT ?,thread,message_id,?,?,?,?,? FROM thread_sources WHERE thread=? AND message_id=? AND
 (SELECT count(*) FROM research_jobs WHERE status IN ('scheduled','running'))<10`,
			crypto.randomUUID(),
			plan.goal,
			plan.query,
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
