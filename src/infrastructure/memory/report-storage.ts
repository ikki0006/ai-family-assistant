// The old job_documents rows continue to reserve links before LINE delivery.
// Only the successful state transition publishes a revision.
export class ReportStorage {
	constructor(private sql: SqlStorage) {
		sql.exec(`CREATE TABLE IF NOT EXISTS spaces(
 id TEXT PRIMARY KEY, title TEXT NOT NULL, created_at INTEGER NOT NULL)`);
		sql.exec(`CREATE TABLE IF NOT EXISTS documents(
 locator TEXT PRIMARY KEY, space TEXT REFERENCES spaces(id))`);
		// A source identifies a particular revision even if a deleted version number is reused.
		// No FK to the job: expiry of an execution must not own a saved document.
		sql.exec(`CREATE TABLE IF NOT EXISTS document_revisions(
 locator TEXT NOT NULL REFERENCES documents(locator) ON DELETE CASCADE,
 revision INTEGER NOT NULL, source_job TEXT NOT NULL UNIQUE, run_version INTEGER NOT NULL,
 parent_job TEXT, created_at INTEGER, goal TEXT NOT NULL, markdown TEXT NOT NULL,
 PRIMARY KEY(locator,revision))`);
		sql.exec(`CREATE TABLE IF NOT EXISTS research_results(
 job TEXT NOT NULL, version INTEGER NOT NULL, body TEXT NOT NULL,
 PRIMARY KEY(job,version), FOREIGN KEY(job,version) REFERENCES research_runs(job,version) ON DELETE CASCADE)`);
		// Saved revisions must retain provenance without a cascading FK to another topic.
		if (
			sql
				.exec(
					"SELECT 1 FROM sqlite_master WHERE name='completed_reports' AND instr(sql,'$.update.parent')=0",
				)
				.toArray().length
		)
			sql.exec("DROP VIEW completed_reports");
		sql.exec(`CREATE VIEW IF NOT EXISTS completed_reports AS
 SELECT j.rowid AS position,d.locator,d.revision,d.job AS source_job,j.version AS run_version,
 COALESCE(d.parent,json_extract(j.workflow,'$.update.parent')) AS parent_job,j.checked AS created_at,j.goal,j.last AS markdown,j.thread
 FROM job_documents d JOIN research_jobs j ON j.id=d.job WHERE j.status='completed'`);
		sql.exec(`CREATE VIEW IF NOT EXISTS verified_reports AS
 SELECT c.*,r.markdown AS verified FROM completed_reports c
 LEFT JOIN document_revisions r ON r.source_job=c.source_job AND r.locator=c.locator
 AND r.revision=c.revision AND r.run_version=c.run_version AND r.markdown=c.markdown
 AND r.parent_job IS c.parent_job AND r.goal=c.goal AND r.created_at IS c.created_at`);
		// Legacy periodic jobs retain just the last successful result, even during retries.
		sql.exec(`CREATE VIEW IF NOT EXISTS latest_periodic_results AS
 SELECT j.rowid AS position,j.id AS job,r.version,j.last AS body
 FROM research_jobs j JOIN research_runs r ON r.job=j.id AND r.at=j.checked
 WHERE j.workflow IS NULL AND r.version=(
 SELECT max(version) FROM research_runs WHERE job=j.id AND outcome IN ('reported','quiet'))`);
		sql.exec(`CREATE TRIGGER IF NOT EXISTS preserve_periodic_result BEFORE UPDATE OF last ON research_jobs
 WHEN OLD.workflow IS NULL AND OLD.checked IS NOT NULL BEGIN
 INSERT OR IGNORE INTO research_results(job,version,body)
 SELECT job,version,body FROM latest_periodic_results WHERE job=OLD.id;
 END`);
		sql.exec(`CREATE TRIGGER IF NOT EXISTS document_created BEFORE INSERT ON document_revisions
 BEGIN INSERT OR IGNORE INTO documents(locator) VALUES(NEW.locator); END`);
		sql.exec(`CREATE TRIGGER IF NOT EXISTS publish_research_result AFTER INSERT ON research_runs
 WHEN NEW.outcome IN ('reported','quiet') BEGIN
 INSERT INTO document_revisions(locator,revision,source_job,run_version,parent_job,created_at,goal,markdown)
 SELECT locator,revision,source_job,run_version,parent_job,created_at,goal,markdown
 FROM completed_reports WHERE source_job=NEW.job AND run_version=NEW.version;
 INSERT INTO research_results(job,version,body)
 SELECT id,version,last FROM research_jobs WHERE id=NEW.job AND version=NEW.version AND workflow IS NULL;
 END`);
		sql.exec(`CREATE TRIGGER IF NOT EXISTS record_document_notice AFTER INSERT ON research_runs
 WHEN NEW.outcome IN ('reported','failed') BEGIN
 INSERT INTO research_results(job,version,body)
 SELECT id,version,last FROM research_jobs WHERE id=NEW.job AND version=NEW.version AND checked=NEW.at AND json_extract(workflow,'$.notice') IS NOT NULL;
 END`);
		sql.exec(`CREATE TRIGGER IF NOT EXISTS discard_unfiled_revision AFTER DELETE ON job_documents
 BEGIN
 DELETE FROM document_revisions WHERE source_job=OLD.job
 AND EXISTS(SELECT 1 FROM documents WHERE locator=OLD.locator AND space IS NULL);
 DELETE FROM documents WHERE locator=OLD.locator AND space IS NULL
 AND NOT EXISTS(SELECT 1 FROM document_revisions WHERE locator=OLD.locator);
 END`);
		sql.exec(`CREATE TABLE IF NOT EXISTS report_migration(
 id INTEGER PRIMARY KEY CHECK(id=1), cursor INTEGER NOT NULL, done INTEGER NOT NULL)`);
		sql.exec("INSERT OR IGNORE INTO report_migration VALUES(1,0,0)");
	}

	// Each pass rechecks live sources; no queued copies of subsequently deleted text.
	migrate() {
		const state = this.sql
			.exec<{ cursor: number; done: number }>("SELECT cursor,done FROM report_migration WHERE id=1")
			.one();
		if (state.done) return;
		const batch = this.sql
			.exec<{ position: number }>(
				"SELECT rowid AS position FROM research_jobs WHERE rowid>? ORDER BY rowid LIMIT 25",
				state.cursor,
			)
			.toArray();
		const end = batch.at(-1)?.position ?? state.cursor;
		this.sql.exec(
			`INSERT OR IGNORE INTO document_revisions(locator,revision,source_job,run_version,parent_job,created_at,goal,markdown)
 SELECT locator,revision,source_job,run_version,parent_job,created_at,goal,markdown
 FROM completed_reports WHERE position>? AND position<=?`,
			state.cursor,
			end,
		);
		this.sql.exec(
			`INSERT OR IGNORE INTO research_results(job,version,body)
 SELECT job,version,body FROM latest_periodic_results WHERE position>? AND position<=?`,
			state.cursor,
			end,
		);
		const { missing } = this.sql
			.exec<{ missing: number }>(
				`SELECT count(*) AS missing
 FROM latest_periodic_results l LEFT JOIN research_results b ON b.job=l.job AND b.version=l.version
 WHERE l.position>? AND l.position<=? AND b.body IS NOT l.body`,
				state.cursor,
				end,
			)
			.one();
		const { mismatches } = this.sql
			.exec<{ mismatches: number }>(
				`SELECT count(*) AS mismatches
 FROM verified_reports WHERE position>? AND position<=? AND verified IS NULL`,
				state.cursor,
				end,
			)
			.one();
		if (!mismatches && !missing)
			this.sql.exec(
				"UPDATE report_migration SET cursor=?,done=? WHERE id=1",
				end,
				Number(batch.length < 25),
			);
		return {
			checked: batch.length,
			mismatches: mismatches + missing,
			done: batch.length < 25 && mismatches + missing === 0,
		};
	}

	revision(key: string, version: number) {
		return this.sql
			.exec<{ markdown: string; goal: string; created_at: number | null }>(
				`SELECT COALESCE(c.verified,c.markdown,d.markdown) AS markdown,
 COALESCE(c.goal,d.goal) AS goal,d.created_at
 FROM document_revisions d LEFT JOIN verified_reports c ON c.source_job=d.source_job
 AND c.locator=d.locator AND c.revision=d.revision WHERE d.locator=? AND d.revision=?`,
				key,
				version,
			)
			.toArray()[0];
	}

	result(job: string, version: number) {
		return this.sql
			.exec<{ body: string | null; locator: string | null; revision: number | null }>(
				`SELECT
 COALESCE(d.verified,d.markdown,l.body,b.body) AS body,d.locator,d.revision
 FROM research_runs r LEFT JOIN research_results b ON b.job=r.job AND b.version=r.version
 LEFT JOIN verified_reports d ON d.source_job=r.job AND d.run_version=r.version
 LEFT JOIN latest_periodic_results l ON l.job=r.job AND l.version=r.version
 WHERE r.job=? AND r.version=?`,
				job,
				version,
			)
			.toArray()[0];
	}
}
