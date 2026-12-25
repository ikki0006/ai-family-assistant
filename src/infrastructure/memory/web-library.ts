import type {
	Edition,
	JobCard,
	JobPage,
	LibraryQuery,
	SpaceLink,
	SpacePage,
} from "../../application/ports/library";
import { type RunEvent, researchOverview } from "../../domain/jobs/overview";
import { publicStatus } from "../../domain/jobs/research";
import { threadLifetime } from "../../domain/threads/thread";
import type { ReportStorage } from "./report-storage";
import { spaceOverview } from "./space-activity";

const size = 10;
const editions = `SELECT d.locator, d.revision AS version, d.goal, d.created_at AS checked, d.markdown,
 w.ref,coalesce(link.ref,h.ref) AS runRef, j.id AS job FROM web_editions d JOIN web_refs w ON w.source=d.source_job
 LEFT JOIN watch_publications p ON p.source=d.source_job LEFT JOIN research_jobs j ON j.id=COALESCE(p.job,d.source_job) LEFT JOIN web_refs link ON link.source=j.id
 LEFT JOIN saved_runs e ON e.publication=d.source_job LEFT JOIN saved_jobs h ON h.id=coalesce(e.job,d.source_job)`;
type Row = Edition & {
	locator: string;
	markdown: string;
	job: string | null;
	runRef: string | null;
};
type Detail = Parameters<typeof researchOverview>[0] & {
	id: string;
	ref: string;
	topic: string | null;
	savedLocator: string | null;
	savedVersion: number | null;
};
type Listing = Parameters<typeof researchOverview>[0] & {
	ref: string;
	topic: string | null;
	at: number | null;
	outcome: RunEvent["outcome"] | null;
	locator: string | null;
	revision: number | null;
	spaceRef: string | null;
	title: string | null;
};

function summary(row: Listing): JobCard {
	const { ref, topic, at, outcome, locator, revision, spaceRef, title } = row;
	const history = at !== null && outcome ? [{ at, outcome }] : [];
	return {
		...researchOverview({ ...row, status: publicStatus(row.status) }, history),
		ref,
		...(topic ? { topic } : {}),
		...(spaceRef && title ? { space: { ref: spaceRef, title } } : {}),
		...(locator && revision ? { published: { key: locator, version: revision, ref } } : {}),
	};
}

function edition({ version, goal, checked, ref }: Edition): Edition {
	return { version, goal, checked, ref };
}

// Opaque links survive natural expiry with a saved revision. Never expose a LINE, thread or job ID.
export class WebLibrary {
	constructor(
		private sql: SqlStorage,
		private reports: ReportStorage,
	) {
		sql.exec(
			"CREATE TABLE IF NOT EXISTS web_refs(source TEXT PRIMARY KEY, ref TEXT NOT NULL UNIQUE DEFAULT (lower(hex(randomblob(16)))))",
		);
		for (const [table, field] of [
			["research_jobs", "id"],
			["spaces", "id"],
			["document_revisions", "source_job"],
		] as const) {
			if (
				!sql
					.exec("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name=?", `web_add_${table}`)
					.toArray().length
			) {
				sql.exec(`INSERT OR IGNORE INTO web_refs(source) SELECT ${field} FROM ${table}`);
				sql.exec(
					`CREATE TRIGGER web_add_${table} AFTER INSERT ON ${table} BEGIN INSERT OR IGNORE INTO web_refs(source) SELECT NEW.${field} WHERE NOT EXISTS(SELECT 1 FROM web_refs WHERE source=NEW.${field}); END`,
				);
			}
			sql.exec(`CREATE TRIGGER IF NOT EXISTS web_drop_${table} AFTER DELETE ON ${table} BEGIN
 DELETE FROM web_refs WHERE source=OLD.${field} AND NOT EXISTS(SELECT 1 FROM research_jobs WHERE id=web_refs.source)
 AND NOT EXISTS(SELECT 1 FROM document_revisions WHERE source_job=web_refs.source)
 AND NOT EXISTS(SELECT 1 FROM spaces WHERE id=source); END`);
		}
		sql.exec(`CREATE VIEW IF NOT EXISTS web_editions AS
 SELECT locator,revision,source_job,goal,created_at,markdown FROM completed_reports
 UNION ALL SELECT r.locator,r.revision,r.source_job,r.goal,r.created_at,r.markdown FROM document_revisions r
 JOIN documents d ON d.locator=r.locator WHERE d.space IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM completed_reports c WHERE c.locator=r.locator AND c.revision=r.revision)`);
	}
	private allDocuments(offset: number): SpacePage {
		const rows = this.sql
			.exec<SpacePage["documents"][number]>(
				`WITH heads AS (SELECT locator,max(revision) AS version FROM web_editions GROUP BY locator)
 SELECT h.locator AS key,h.version,e.created_at AS checked,s.title AS space,
 (SELECT goal FROM web_editions WHERE locator=h.locator ORDER BY revision LIMIT 1) AS title
 FROM heads h JOIN web_editions e ON e.locator=h.locator AND e.revision=h.version
 LEFT JOIN documents d ON d.locator=h.locator LEFT JOIN spaces s ON s.id=d.space
 ORDER BY checked DESC,key LIMIT ? OFFSET ?`,
				size + 1,
				offset,
			)
			.toArray();
		return { items: [], documents: rows.slice(0, size), more: rows.length > size };
	}
	spaces({ space, page, all, section }: LibraryQuery): SpacePage {
		const offset = (page - 1) * size;
		if (all) return this.allDocuments(offset);
		if (!space) {
			const rows = this.sql
				.exec<SpacePage["items"][number]>(
					`SELECT w.ref,s.title,
 (SELECT count(*) FROM documents WHERE space=s.id) AS count,
 (SELECT count(*) FROM space_plans WHERE space=s.id) AS pending
 FROM spaces s JOIN web_refs w ON w.source=s.id ORDER BY s.created_at DESC,s.id LIMIT ? OFFSET ?`,
					size + 1,
					offset,
				)
				.toArray();
			return { items: rows.slice(0, size), documents: [], more: rows.length > size };
		}
		const selected = this.sql
			.exec<SpaceLink>(
				"SELECT w.ref,s.title FROM spaces s JOIN web_refs w ON w.source=s.id WHERE w.ref=?",
				space,
			)
			.toArray()[0];
		if (!selected) return { items: [], documents: [], more: false };
		if (section === "jobs") {
			const { jobs, more } = this.list(offset, space);
			return { selected, items: [], documents: [], jobs, more: !!more };
		}
		if (section === "topics") return this.spaceTopics(selected, offset);
		if (section === "overview") {
			return {
				selected,
				items: [],
				documents: this.documents(space, 0, 3),
				...spaceOverview(this.sql, space, offset, size),
			};
		}
		const docs = this.documents(space, offset, size + 1);
		const pending = this.sql
			.exec<{ ref: string; goal: string }>(
				"SELECT w.ref,j.goal FROM space_plans p JOIN web_refs sw ON sw.source=p.space JOIN research_jobs j ON j.id=p.job JOIN web_refs w ON w.source=j.id WHERE sw.ref=? ORDER BY j.due,j.id LIMIT ? OFFSET ?",
				space,
				size + 1,
				offset,
			)
			.toArray();
		return {
			selected,
			pending: pending.slice(0, size),
			items: [],
			documents: docs.slice(0, size),
			more: docs.length > size || pending.length > size,
		};
	}
	private documents(space: string, offset: number, limit: number) {
		return this.sql
			.exec<SpacePage["documents"][number]>(
				`SELECT d.locator AS key,
 (SELECT goal FROM document_revisions WHERE locator=d.locator ORDER BY revision LIMIT 1) AS title,
 r.revision AS version,r.created_at AS checked FROM documents d JOIN web_refs w ON w.source=d.space
 JOIN document_revisions r ON r.locator=d.locator WHERE w.ref=?
 AND r.revision=(SELECT max(revision) FROM document_revisions WHERE locator=d.locator)
 ORDER BY checked DESC,key LIMIT ? OFFSET ?`,
				space,
				limit,
				offset,
			)
			.toArray();
	}
	private spaceTopics(selected: SpaceLink, offset: number): SpacePage {
		const rows = this.sql
			.exec<{ ref: string; title: string; updated: number; count: number }>(
				`SELECT w.ref,coalesce(nullif(t.title,''),substr(nullif(t.summary,''),1,70),'タイトル未設定の話題') AS title,
 t.last_message_at AS updated,count(*) AS count
 FROM space_job_links l JOIN web_refs sw ON sw.source=l.space
 JOIN threads t ON t.id=l.thread JOIN web_topics w ON w.thread=t.id
 WHERE sw.ref=? AND (t.last_message_at>=? OR EXISTS(SELECT 1 FROM research_jobs j WHERE j.thread=t.id AND j.status IN ('scheduled','running','waiting','planned','working')))
 GROUP BY t.id ORDER BY updated DESC,t.id LIMIT ? OFFSET ?`,
				selected.ref,
				Date.now() - threadLifetime,
				size + 1,
				offset,
			)
			.toArray();
		return {
			selected,
			items: [],
			documents: [],
			topics: rows.slice(0, size),
			more: rows.length > size,
		};
	}
	private space(key: string | null, job: string | null) {
		return this.sql
			.exec<SpaceLink>(
				`SELECT w.ref,s.title FROM spaces s JOIN web_refs w ON w.source=s.id
 WHERE s.id=coalesce((SELECT space FROM documents WHERE locator=?),(SELECT space FROM space_job_links WHERE job=?))`,
				key,
				job,
			)
			.toArray()[0];
	}
	report(q: LibraryQuery): JobPage {
		const key = q.document ?? "";
		const latest = this.sql
			.exec<Row>(`${editions} WHERE d.locator=? ORDER BY d.revision DESC LIMIT 1`, key)
			.toArray()[0];
		const row =
			q.version === undefined
				? latest
				: this.sql
						.exec<Row>(`${editions} WHERE d.locator=? AND d.revision=?`, key, q.version)
						.toArray()[0];
		if (!row || !latest || (q.revision && row.ref !== q.revision)) return { jobs: [] };
		const versions = this.sql
			.exec<Edition>(
				`SELECT d.revision AS version,d.goal,d.created_at AS checked,w.ref
 FROM web_editions d JOIN web_refs w ON w.source=d.source_job WHERE d.locator=? ORDER BY d.revision DESC LIMIT ? OFFSET ?`,
				key,
				size + 1,
				(q.page - 1) * size,
			)
			.toArray();
		const space = this.space(key, row.job);
		const previous = this.sql
			.exec<{ markdown: string }>(
				"SELECT markdown FROM web_editions WHERE locator=? AND revision=?",
				key,
				row.version - 1,
			)
			.toArray()[0]?.markdown;
		return {
			jobs: [
				{
					goal: row.goal,
					status: "completed",
					next: null,
					remaining: 0,
					checked: row.checked,
					last: row.markdown,
					history: [],
					document: { key, version: row.version, markdown: row.markdown },
					edition: edition(row),
					...(space ? { space } : {}),
					...(row.runRef ? { ref: row.runRef } : {}),
				},
			],
			versions: versions.slice(0, size),
			latest: latest.version,
			previous,
			more: versions.length > size,
		};
	}
	private events(job: string, offset: number) {
		return this.sql
			.exec<RunEvent & { version: number }>(
				"SELECT version,at,outcome FROM research_runs WHERE job=? UNION ALL SELECT version,at,outcome FROM saved_runs WHERE job=? ORDER BY version DESC LIMIT ? OFFSET ?",
				job,
				job,
				size + 1,
				offset,
			)
			.toArray();
	}
	private publication(job: string, version: number) {
		return this.sql
			.exec<{ key: string; version: number; ref: string }>(
				`SELECT r.locator AS key,r.revision AS version,w.ref FROM document_revisions r JOIN web_refs w ON w.source=r.source_job
 WHERE r.source_job=coalesce((SELECT source FROM watch_publications WHERE job=? AND version=?),(SELECT publication FROM saved_runs WHERE job=? AND version=?))`,
				job,
				version,
				job,
				version,
			)
			.toArray()[0];
	}
	// Page by the latest run before loading progress and links. Only a completed job
	// publishes its reserved edition. Its body is read through the pinned link.
	private list(offset: number, space?: string): JobPage {
		const rows = this.sql
			.exec<Listing>(
				`WITH page AS (
 SELECT j.id,r.at,r.outcome,j.status IN ('scheduled','running','waiting','planned','working') AS active,
 coalesce(r.at,j.due) AS recent
 FROM research_jobs j LEFT JOIN research_runs r ON r.job=j.id AND r.version=(
 SELECT max(version) FROM research_runs WHERE job=j.id)
 WHERE (?1 IS NULL OR j.id IN (SELECT job FROM space_job_links WHERE space=(SELECT source FROM web_refs WHERE ref=?1)))
 UNION ALL
 SELECT a.id,r.at,r.outcome,0,coalesce(r.at,a.due) FROM saved_jobs a
 LEFT JOIN saved_runs r ON r.job=a.id AND r.version=(SELECT max(version) FROM saved_runs WHERE job=a.id)
 WHERE (?1 IS NULL OR a.id IN (SELECT job FROM space_job_links WHERE space=(SELECT source FROM web_refs WHERE ref=?1)))
 ORDER BY active DESC,recent DESC,id LIMIT ? OFFSET ?)
 SELECT coalesce(j.goal,a.goal) AS goal,coalesce(j.status,a.status) AS status,j.available,j.remaining,
 coalesce(j.checked,a.checked) AS checked,j.workflow,
 CASE WHEN l.revision IS NULL AND a.id IS NULL THEN j.last ELSE '' END AS last,
 coalesce(w.ref,a.ref) AS ref,t.ref AS topic,p.at,p.outcome,
 l.locator,l.revision,s.title,sw.ref AS spaceRef
 FROM page p LEFT JOIN research_jobs j ON j.id=p.id LEFT JOIN web_refs w ON w.source=j.id
 LEFT JOIN saved_jobs a ON a.id=p.id
 LEFT JOIN web_topics t ON t.thread=j.thread
 JOIN space_job_links l ON l.job=p.id
 LEFT JOIN spaces s ON s.id=l.space
 LEFT JOIN web_refs sw ON sw.source=s.id
 ORDER BY p.active DESC,p.recent DESC,p.id`,
				space ?? null,
				size + 1,
				offset,
			)
			.toArray();
		return { jobs: rows.slice(0, size).map(summary), more: rows.length > size };
	}
	private card(job: Detail, history: (RunEvent & { version: number })[]): JobCard {
		const row = this.sql.exec<Row>(`${editions} WHERE d.source_job=?`, job.id).toArray()[0];
		const space = this.space(row?.locator ?? job.savedLocator, job.id);
		const document = row
			? { key: row.locator, version: row.version, markdown: row.markdown }
			: undefined;
		const events = history.map(({ at, outcome, version }) => ({
			at,
			outcome,
			published: this.publication(job.id, version),
			body: job.savedLocator
				? version === job.savedVersion
					? (row?.markdown ?? null)
					: null
				: this.reports.result(job.id, version)?.body || null,
		}));
		return {
			...researchOverview(job, history, document),
			ref: job.ref,
			...(job.topic ? { topic: job.topic } : {}),
			...(space ? { space } : {}),
			...(row ? { edition: edition(row) } : {}),
			events,
		};
	}
	jobs(q: LibraryQuery): JobPage {
		if (q.document) return this.report(q);
		const offset = (q.page - 1) * size;
		if (!q.run) return this.list(offset);
		const job = this.sql
			.exec<Detail>(
				`SELECT j.id,j.goal,j.status,j.available,j.remaining,j.checked,j.workflow,j.last,w.ref,t.ref AS topic,NULL AS savedLocator,NULL AS savedVersion
 FROM research_jobs j JOIN web_refs w ON w.source=j.id LEFT JOIN web_topics t ON t.thread=j.thread WHERE w.ref=?
 UNION ALL SELECT a.id,a.goal,a.status,0,0,a.checked,NULL,'',a.ref,NULL,r.locator,r.run_version
 FROM saved_jobs a JOIN document_revisions r ON r.source_job=a.anchor WHERE a.ref=?`,
				q.run,
				q.run,
			)
			.toArray()[0];
		if (!job) return { jobs: [] };
		const history = this.events(job.id, offset);
		return {
			jobs: [this.card({ ...job, status: publicStatus(job.status) }, history.slice(0, size))],
			more: history.length > size,
		};
	}
}
