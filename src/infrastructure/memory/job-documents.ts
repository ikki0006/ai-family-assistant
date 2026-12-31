import type { RevisionCandidate } from "../../application/ports/spaces";
import type { ResearchJob } from "../../domain/jobs/research";
import { type DocumentRef, workflow } from "../../domain/jobs/workflow";

export class JobDocuments {
	constructor(private sql: SqlStorage) {
		sql.exec(
			"CREATE TABLE IF NOT EXISTS revision_prompts(message TEXT PRIMARY KEY REFERENCES thread_sources(message_id) ON DELETE CASCADE,parent TEXT NOT NULL REFERENCES document_revisions(source_job) ON DELETE CASCADE)",
		);
		sql.exec(`CREATE TABLE IF NOT EXISTS job_documents(
 job TEXT PRIMARY KEY REFERENCES research_jobs(id) ON DELETE CASCADE,
 parent TEXT REFERENCES job_documents(job) ON DELETE CASCADE,
 locator TEXT NOT NULL, revision INTEGER NOT NULL,
 UNIQUE(locator,revision))`);
		sql.exec(`CREATE TRIGGER IF NOT EXISTS discard_document AFTER UPDATE OF status ON research_jobs
 WHEN NEW.status IN ('cancelled','failed') BEGIN DELETE FROM job_documents WHERE job=NEW.id; END`);
		sql.exec(`CREATE TRIGGER IF NOT EXISTS clear_derived_report AFTER DELETE ON job_documents
 BEGIN UPDATE research_jobs SET last='',pending=NULL WHERE id=OLD.job; END`);
	}
	// Compare two adjacent, complete publications, never an in-progress job or a watch append.
	recentEditions(now: number) {
		return this.sql
			.exec<{
				key: string;
				version: number;
				parent: string;
				space: string;
				thread: string;
				title: string;
				before: string;
				after: string;
			}>(
				`SELECT d.locator AS key,r.revision AS version,r.source_job AS parent,d.space,s.thread,
 first.goal AS title,b.markdown AS before,r.markdown AS after
 FROM document_revisions r JOIN documents d ON d.locator=r.locator
 JOIN document_revisions b ON b.locator=d.locator AND b.source_job=r.parent_job AND b.revision=r.revision-1
 JOIN document_revisions first ON first.locator=d.locator AND first.revision=1
 JOIN revision_sources s ON s.job=r.source_job JOIN threads t ON t.id=s.thread
 WHERE d.space IS NOT NULL AND t.status IN ('active','waiting') AND r.created_at BETWEEN ? AND ?
 AND length(r.markdown)<=2000 AND length(b.markdown)<=2000
 AND NOT EXISTS(SELECT 1 FROM watch_publications w WHERE w.source=r.source_job)
 AND r.revision=(SELECT max(revision) FROM document_revisions WHERE locator=d.locator)
 ORDER BY r.created_at DESC,r.locator LIMIT 8`,
				now - 86400000,
				now,
			)
			.toArray();
	}
	revisionTargets(thread: string, title: string) {
		return this.sql
			.exec<{ key: string; parent: string; space: string; version: number }>(
				`SELECT d.locator AS key,r.source_job AS parent,d.space,r.revision AS version
 FROM documents d JOIN document_revisions r ON r.locator=d.locator
 WHERE d.space IS NOT NULL AND r.revision=(SELECT max(revision) FROM document_revisions WHERE locator=d.locator)
 AND (SELECT goal FROM document_revisions WHERE locator=d.locator ORDER BY revision LIMIT 1)=?
 AND EXISTS(SELECT 1 FROM revision_sources x JOIN document_revisions v ON x.job=v.source_job WHERE x.thread=? AND v.locator=d.locator)
 LIMIT 2`,
				title,
				thread,
			)
			.toArray();
	}
	search(
		term: string,
		key?: string,
		scope?: { space?: string; thread?: string },
	): RevisionCandidate[] {
		const query = term.normalize("NFKC").trim().toLowerCase();
		if (!key && ((!query && !scope?.space && !scope?.thread) || query === "不明")) return [];

		const rows = this.sql
			.exec<{
				key: string;
				title: string;
				version: number;
				parent: string;
				space: string;
				name: string;
			}>(
				`WITH heads AS (
 SELECT r.locator AS key,r.revision AS version,r.source_job AS parent,r.created_at,d.space,s.title AS name,
 (SELECT goal FROM document_revisions WHERE locator=r.locator ORDER BY revision LIMIT 1) AS title,
 substr(r.markdown,1,200) AS summary FROM document_revisions r JOIN documents d ON d.locator=r.locator
 JOIN spaces s ON s.id=d.space WHERE r.revision=(SELECT max(revision) FROM document_revisions WHERE locator=r.locator)
 AND (? IS NULL OR s.title=? COLLATE NOCASE)
 AND (? IS NULL OR EXISTS(SELECT 1 FROM revision_sources x JOIN document_revisions y
 ON y.source_job=x.job WHERE x.thread=? AND y.locator=r.locator))
)
 SELECT key,version,parent,space,name,title FROM heads WHERE (? IS NOT NULL AND key=?) OR (? IS NULL AND
 (instr(lower(name),?) OR instr(lower(title),?) OR instr(lower(summary),?) OR substr(key,1,8)=?))
 ORDER BY created_at DESC,key LIMIT ?`,
				scope?.space ?? null,
				scope?.space ?? null,
				scope?.thread ?? null,
				scope?.thread ?? null,
				key ?? null,
				key ?? null,
				key ?? null,

				query,
				query,
				query,
				query.replace(/^#/, ""),
				6,
			)
			.toArray();
		return rows.map(({ key, version, parent, space, name, title }) => ({
			title,
			space: name,
			update: { key, version, parent, space },
		}));
	}
	excerpt(key: string, version: number, revision?: string) {
		return this.sql
			.exec<{ text: string; truncated: number }>(
				`SELECT substr(r.markdown,1,2000) AS text,length(r.markdown)>2000 AS truncated
 FROM document_revisions r JOIN documents d ON d.locator=r.locator
 JOIN web_refs w ON w.source=r.source_job
 WHERE r.locator=? AND r.revision=? AND d.space IS NOT NULL AND (? IS NULL OR w.ref=?)`,
				key,
				version,
				revision ?? null,
				revision ?? null,
			)
			.toArray()[0];
	}
	linkPrompt(message: string, ref: DocumentRef) {
		if (ref.parent)
			this.sql.exec(
				"INSERT OR IGNORE INTO revision_prompts SELECT ?,source_job FROM document_revisions WHERE locator=? AND revision=? AND source_job=?",
				message,
				ref.key,
				ref.version,
				ref.parent,
			);
	}
	quoted(lineId: string) {
		return this.sql
			.exec<{ key: string }>(
				`SELECT d.locator AS key FROM thread_members t JOIN research_jobs j ON t.message_id='research:'||j.id||':'||j.due
 JOIN document_revisions d ON d.source_job=j.id WHERE t.line_id=?
 UNION SELECT w.locator FROM thread_members t JOIN watch_publications p ON p.delivery=t.message_id JOIN document_watches w ON w.job=p.job WHERE t.line_id=?
 UNION SELECT d.locator FROM thread_members t JOIN revision_prompts p ON p.message=t.message_id JOIN document_revisions d ON d.source_job=p.parent WHERE t.line_id=?`,
				lineId,
				lineId,
				lineId,
			)
			.toArray()[0]?.key;
	}
	reference(job: string) {
		const doc = this.get(job);
		if (doc && this.latest(doc.key)?.job === job) return { key: doc.key, version: doc.version };
	}
	get(job: string) {
		return this.sql
			.exec<DocumentRef & { markdown: string }>(
				"SELECT locator AS key,revision AS version,markdown FROM document_revisions WHERE source_job=?",
				job,
			)
			.toArray()[0];
	}
	latest(key: string) {
		return this.sql
			.exec<{
				job: string;
				thread: string | null;
				goal: string;
				revision: number;
				markdown: string;
				space: string | null;
			}>(
				`SELECT r.source_job AS job,j.thread,r.goal,r.revision,r.markdown,d.space
 FROM document_revisions r JOIN documents d ON d.locator=r.locator
 LEFT JOIN research_jobs j ON j.id=r.source_job
 WHERE r.locator=? ORDER BY r.revision DESC LIMIT 1`,
				key,
			)
			.toArray()[0];
	}
	target(thread: string, ref: DocumentRef) {
		const row = this.latest(ref.key);
		if (
			row &&
			(ref.space ? row.space === ref.space && row.job === ref.parent : row.thread === thread) &&
			row.revision === ref.version &&
			(!ref.parent || row.job === ref.parent)
		)
			return row;
	}
	prior(job: ResearchJob) {
		const ref = job.workflow && workflow(job.workflow).update;
		if (!ref) return;
		const row = this.target(job.thread, ref);
		if (!row) throw Error("Stale document");
		return row;
	}
	stage(job: ResearchJob) {
		const existing = this.sql
			.exec<DocumentRef>(
				"SELECT locator AS key,revision AS version FROM job_documents WHERE job=?",
				job.id,
			)
			.toArray()[0];
		const prior = this.prior(job);
		if (existing) return existing;
		const ref = job.workflow && workflow(job.workflow).update;
		const key = ref ? ref.key : crypto.randomUUID();
		const version = (prior?.revision ?? 0) + 1;
		if (
			prior?.space &&
			this.sql
				.exec(
					`SELECT 1 FROM document_watches w JOIN research_jobs j ON w.job=j.id
 WHERE w.locator=? AND w.delivery IS NOT NULL AND j.status IN ('running','scheduled') LIMIT 1`,
					key,
				)
				.toArray().length
		)
			throw Error("Edition reserved");
		this.sql.exec(
			"INSERT INTO job_documents(job,parent,locator,revision) VALUES(?,?,?,?)",
			job.id,
			prior?.space ? null : (prior?.job ?? null),
			key,
			version,
		);
		return { key, version };
	}
}
