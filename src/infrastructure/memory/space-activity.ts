import type { SpaceOverview } from "../../application/ports/library";

// The event log is derived from the same records as the job and edition pages.
// No copy of a deleted conversation or report survives in a separate feed.
export function spaceOverview(sql: SqlStorage, ref: string, offset: number, limit: number) {
	const active = sql
		.exec<SpaceOverview["active"][number]>(
			`SELECT w.ref,j.goal,
 CASE WHEN j.status IN ('scheduled','planned') THEN j.available END AS next,l.pending
 FROM space_job_links l JOIN web_refs sw ON sw.source=l.space JOIN research_jobs j ON j.id=l.job
 JOIN web_refs w ON w.source=j.id
 WHERE sw.ref=? AND j.status IN ('scheduled','running','waiting','planned','working')
 ORDER BY next,j.id LIMIT 3`,
			ref,
		)
		.toArray();
	const rows = sql
		.exec<SpaceOverview["events"][number]>(
			`WITH records AS (
 SELECT j.id,j.goal,w.ref,e.version,e.at,e.outcome,p.source
 FROM research_jobs j JOIN research_runs e ON e.job=j.id JOIN web_refs w ON w.source=j.id
 LEFT JOIN watch_publications p ON p.job=e.job AND p.version=e.version
 UNION ALL
 SELECT j.id,j.goal,j.ref,e.version,e.at,e.outcome,e.publication
 FROM saved_jobs j JOIN saved_runs e ON e.job=j.id
 ), recent AS (
 SELECT x.goal AS title,x.at,x.outcome,x.ref AS run,x.version AS attempt,
 r.locator AS key,r.revision AS version,v.ref AS revision
 FROM records x JOIN space_job_links l ON l.job=x.id JOIN web_refs s ON s.source=l.space
 LEFT JOIN document_revisions r ON r.source_job=coalesce(x.source,x.id) AND r.run_version=x.version
 LEFT JOIN web_refs v ON v.source=r.source_job WHERE s.ref=?1
 UNION ALL
 SELECT 'スペースを作成',s.created_at,'created',NULL,0,NULL,NULL,NULL
 FROM spaces s JOIN web_refs w ON s.id=w.source WHERE w.ref=?1)
 SELECT title,at,outcome,run,key,version,revision FROM recent
 ORDER BY at DESC,run,attempt DESC LIMIT ? OFFSET ?`,
			ref,
			limit + 1,
			offset,
		)
		.toArray();
	return { overview: { active, events: rows.slice(0, limit) }, more: rows.length > limit };
}
