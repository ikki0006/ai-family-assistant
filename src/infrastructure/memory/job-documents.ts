import type { RevisionCandidate } from "../../application/ports/spaces";
import type { ResearchJob } from "../../domain/jobs/research";
import { type DocumentRef, workflow } from "../../domain/jobs/workflow";

export class JobDocuments {
	constructor(private sql: SqlStorage) {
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
	search(
		term: string,
		key?: string,
		scope?: { space?: string; thread?: string },
	): RevisionCandidate[] {
		const query = term.normalize("NFKC").trim().toLowerCase();
		if (!key && ((!query && !scope?.space && !scope?.thread) || query === "不明")) return [];
		const recent = query === "直前" && !key && !scope;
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
 AND NOT EXISTS(SELECT 1 FROM verified_reports v WHERE v.locator=r.locator AND verified IS NULL))
 SELECT key,version,parent,space,name,title FROM heads WHERE (? IS NOT NULL AND key=?) OR (? IS NULL AND
 (? OR instr(lower(name),?) OR instr(lower(title),?) OR instr(lower(summary),?) OR substr(key,1,8)=?))
 ORDER BY created_at DESC,key LIMIT ?`,
				scope?.space ?? null,
				scope?.space ?? null,
				scope?.thread ?? null,
				scope?.thread ?? null,
				key ?? null,
				key ?? null,
				key ?? null,
				Number(recent),
				query,
				query,
				query,
				query.replace(/^#/, ""),
				recent ? 1 : 6,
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
	quoted(lineId: string) {
		return this.sql
			.exec<{ key: string }>(
				`SELECT d.locator AS key FROM thread_members t JOIN research_jobs j ON t.message_id='research:'||j.id||':'||j.due
 JOIN job_documents d ON d.job=j.id WHERE t.line_id=? AND j.status='completed'
 UNION SELECT w.locator FROM thread_members t JOIN watch_publications p ON p.delivery=t.message_id JOIN document_watches w ON w.job=p.job WHERE t.line_id=?`,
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
				`SELECT c.locator AS key,c.revision AS version,COALESCE(c.verified,c.markdown) AS markdown
 FROM verified_reports c WHERE c.source_job=?`,
				job,
			)
			.toArray()[0];
	}
	latest(key: string) {
		const saved = this.sql
			.exec<{
				job: string;
				thread: string | null;
				goal: string;
				revision: number;
				markdown: string;
				space: string;
			}>(
				`SELECT r.source_job AS job,j.thread,r.goal,r.revision,r.markdown,d.space
 FROM document_revisions r JOIN documents d ON d.locator=r.locator
 LEFT JOIN research_jobs j ON j.id=r.source_job
 WHERE r.locator=? AND d.space IS NOT NULL ORDER BY r.revision DESC LIMIT 1`,
				key,
			)
			.toArray()[0];
		if (saved) {
			if (
				this.sql
					.exec("SELECT 1 FROM verified_reports WHERE locator=? AND verified IS NULL LIMIT 1", key)
					.toArray().length
			)
				return;
			return saved;
		}
		return this.sql
			.exec<{
				job: string;
				thread: string;
				goal: string;
				revision: number;
				markdown: string;
				space?: string;
			}>(
				`SELECT c.source_job AS job,c.thread,c.goal,c.revision,COALESCE(c.verified,c.markdown) AS markdown
 FROM verified_reports c
 WHERE c.locator=? ORDER BY c.revision DESC LIMIT 1`,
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
