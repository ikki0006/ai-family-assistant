// The retained rows are read-only. Keep the original Web reference but never the
// LINE message text, search terms, result drafts or a runnable workflow.
export function installSavedJobs(sql: SqlStorage) {
	sql.exec(`CREATE TABLE IF NOT EXISTS saved_jobs(
 id TEXT PRIMARY KEY,ref TEXT NOT NULL UNIQUE,thread TEXT NOT NULL,message TEXT,
 goal TEXT NOT NULL,status TEXT NOT NULL,due INTEGER NOT NULL,checked INTEGER,
 anchor TEXT NOT NULL REFERENCES document_revisions(source_job) ON DELETE CASCADE)`);
	sql.exec("CREATE INDEX IF NOT EXISTS saved_anchor ON saved_jobs(anchor)");
	sql.exec("CREATE INDEX IF NOT EXISTS saved_message ON saved_jobs(message)");
	sql.exec("CREATE INDEX IF NOT EXISTS saved_thread ON saved_jobs(thread)");
	sql.exec(`CREATE TABLE IF NOT EXISTS saved_runs(
 job TEXT NOT NULL REFERENCES saved_jobs(id) ON DELETE CASCADE,
 version INTEGER NOT NULL,at INTEGER NOT NULL,outcome TEXT NOT NULL,
 publication TEXT UNIQUE REFERENCES document_revisions(source_job) ON DELETE CASCADE,
 PRIMARY KEY(job,version))`);
	// Only natural expiry uses this view. The copy and cascade run in a single
	// SQLite statement. Explicit removal must never create a new archive.
	sql.exec("CREATE VIEW IF NOT EXISTS expiring_threads AS SELECT id,last_message_at FROM threads");
	sql.exec(`CREATE TRIGGER IF NOT EXISTS archive_on_expiry INSTEAD OF DELETE ON expiring_threads BEGIN
 INSERT INTO saved_jobs(id,ref,thread,message,goal,status,due,checked,anchor)
 SELECT j.id,w.ref,j.thread,j.source,j.goal,j.status,j.due,j.checked,r.source_job
 FROM research_jobs j JOIN web_refs w ON w.source=j.id
 LEFT JOIN document_watches watch ON watch.job=j.id
 LEFT JOIN document_revisions own ON own.source_job=j.id
 JOIN document_revisions r ON r.source_job=coalesce(own.source_job,watch.parent,json_extract(j.workflow,'$.update.parent'))
 JOIN documents d ON d.locator=r.locator AND d.space IS NOT NULL
 WHERE j.thread=OLD.id AND j.status IN ('completed','cancelled','failed')
 AND (own.source_job IS NOT NULL OR watch.space=d.space OR json_extract(j.workflow,'$.update.space')=d.space);
 INSERT INTO saved_runs(job,version,at,outcome,publication)
 SELECT e.job,e.version,e.at,e.outcome,p.source FROM research_jobs j
 JOIN saved_jobs h ON h.id=j.id JOIN research_runs e ON e.job=j.id
 LEFT JOIN watch_publications p ON p.job=e.job AND p.version=e.version
 WHERE j.thread=OLD.id;
 DELETE FROM threads WHERE id=OLD.id;
 END`);
}
