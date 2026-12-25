// Exactly one row per job. Resolve membership from the approved destination or
// the actual document, so filing an existing document also links its earlier jobs.
// "revision" is only a published result, never a reservation or update target.
export function installSpaceLinks(sql: SqlStorage) {
	sql.exec(`CREATE VIEW IF NOT EXISTS space_job_links AS
 SELECT j.id AS job, j.thread, coalesce(d.space,p.space) AS space,
 coalesce(owned.locator,d.locator) AS locator, owned.revision, p.space IS NOT NULL AS pending
 FROM research_jobs j
 LEFT JOIN job_documents owned ON owned.job=j.id AND j.status='completed'
 LEFT JOIN space_plans p ON p.job=j.id
 LEFT JOIN document_watches watch ON watch.job=j.id
 LEFT JOIN documents d ON d.locator=coalesce(owned.locator,watch.locator,json_extract(j.workflow,'$.update.key'))
 UNION ALL
 SELECT a.id,NULL,d.space,r.locator,CASE WHEN a.anchor=a.id THEN r.revision END,0
 FROM saved_jobs a JOIN document_revisions r ON r.source_job=a.anchor
 JOIN documents d ON d.locator=r.locator`);
}
