import { diagnostics } from "../observability/diagnostics";

// Only data conflicts defer a step. Unexpected SQL or schema errors must still surface.
type Conflict = "report_migration_mismatch" | "thread_migration_mismatch";
// Per-family SQLite. A step must be replayable until the completion marker is durable.
export function installOnce(sql: SqlStorage, name: string, apply: () => undefined | Conflict) {
	sql.exec("CREATE TABLE IF NOT EXISTS schema_steps(name TEXT PRIMARY KEY)");
	if (sql.exec("SELECT 1 FROM schema_steps WHERE name=?", name).toArray().length) return;
	const conflict = apply();
	if (conflict) {
		diagnostics.failure(conflict);
		return;
	}
	sql.exec("INSERT INTO schema_steps VALUES(?)", name);
}

export function importThreads(sql: SqlStorage) {
	installOnce(sql, "thread-sources", () => {
		sql.exec(
			"INSERT OR IGNORE INTO threads(id,created_at,last_message_at) SELECT thread,min(at),max(at) FROM thread_members JOIN family_messages ON message_id=id GROUP BY thread",
		);
		sql.exec(
			"INSERT OR IGNORE INTO thread_sources(message_id,thread) SELECT message_id,thread FROM thread_members",
		);
		if (
			sql
				.exec(
					"SELECT 1 FROM thread_members m LEFT JOIN thread_sources s USING(message_id) WHERE s.thread IS NOT m.thread LIMIT 1",
				)
				.toArray().length
		)
			return "thread_migration_mismatch";
	});
}

// Only a completed delivery can create an edition. Reservations and failed runs have no body.
export const deliveredEdition = `SELECT d.locator,d.revision,d.job AS source_job,j.version AS run_version,
 COALESCE(d.parent,json_extract(j.workflow,'$.update.parent')) AS parent_job,j.checked AS created_at,j.goal,j.last AS markdown
 FROM job_documents d JOIN research_jobs j ON j.id=d.job WHERE j.status='completed'`;

const periodic = `SELECT j.id AS job,r.version,j.last AS body
 FROM research_jobs j JOIN research_runs r ON r.job=j.id AND r.at=j.checked
 WHERE j.workflow IS NULL AND r.version=(
 SELECT max(version) FROM research_runs WHERE job=j.id AND outcome IN ('reported','quiet'))`;

// Compare before retiring the old views. No body is copied out of SQLite or overwritten.
export function importReports(sql: SqlStorage) {
	installOnce(sql, "published-editions", () => {
		sql.exec(`INSERT OR IGNORE INTO document_revisions(locator,revision,source_job,run_version,parent_job,created_at,goal,markdown)
  ${deliveredEdition} AND NOT EXISTS(SELECT 1 FROM document_revisions WHERE source_job=d.job)`);
		sql.exec(`INSERT OR IGNORE INTO research_results(job,version,body) ${periodic}`);
		const conflict = sql.exec(`SELECT 1 FROM (${deliveredEdition}) c
  LEFT JOIN document_revisions r ON r.source_job=c.source_job
  WHERE r.locator IS NOT c.locator OR r.revision IS NOT c.revision OR r.run_version IS NOT c.run_version
  OR r.parent_job IS NOT c.parent_job OR r.created_at IS NOT c.created_at OR r.goal IS NOT c.goal OR r.markdown IS NOT c.markdown
  UNION ALL SELECT 1 FROM (${periodic}) p LEFT JOIN research_results b ON b.job=p.job AND b.version=p.version
  WHERE b.body IS NOT p.body LIMIT 1`);
		if (conflict.toArray().length) return "report_migration_mismatch";
		sql.exec("DROP TRIGGER IF EXISTS preserve_periodic_result");
		sql.exec("DROP TRIGGER IF EXISTS publish_research_result");
		// Rebuild the job index from published revisions when installing space links.
		sql.exec("DROP VIEW IF EXISTS space_job_links");
		sql.exec("DROP VIEW IF EXISTS web_editions");
		sql.exec("DROP VIEW IF EXISTS verified_reports");
		sql.exec("DROP VIEW IF EXISTS completed_reports");
		sql.exec("DROP VIEW IF EXISTS latest_periodic_results");
		sql.exec("DROP TABLE IF EXISTS report_migration");
	});
}
