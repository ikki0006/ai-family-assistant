import { deliveredEdition, importReports } from "./schema-steps";
// job_documents reserves delivery links. Only published revisions are readable.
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
		sql.exec(`CREATE TRIGGER IF NOT EXISTS document_created BEFORE INSERT ON document_revisions
 BEGIN INSERT OR IGNORE INTO documents(locator) VALUES(NEW.locator); END`);
		importReports(sql);
		sql.exec(`CREATE TRIGGER IF NOT EXISTS publish_research_result AFTER INSERT ON research_runs
 WHEN NEW.outcome IN ('reported','quiet') BEGIN
 INSERT INTO document_revisions(locator,revision,source_job,run_version,parent_job,created_at,goal,markdown)
 ${deliveredEdition} AND d.job=NEW.job AND j.version=NEW.version;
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
	}

	revision(key: string, version: number) {
		return this.sql
			.exec<{ markdown: string; goal: string; created_at: number | null }>(
				"SELECT markdown,goal,created_at FROM document_revisions WHERE locator=? AND revision=?",
				key,
				version,
			)
			.toArray()[0];
	}

	result(job: string, version: number) {
		return this.sql
			.exec<{ body: string | null; locator: string | null; revision: number | null }>(
				`SELECT
 COALESCE(d.markdown,b.body) AS body,d.locator,d.revision
 FROM research_runs r LEFT JOIN research_results b ON b.job=r.job AND b.version=r.version
 LEFT JOIN document_revisions d ON d.source_job=r.job AND d.run_version=r.version
 WHERE r.job=? AND r.version=?`,
				job,
				version,
			)
			.toArray()[0];
	}
}
