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
	reference(job: string) {
		const doc = this.get(job);
		if (doc && this.latest(doc.key)?.job === job) return { key: doc.key, version: doc.version };
	}
	get(job: string) {
		return this.sql
			.exec<DocumentRef & { markdown: string }>(
				"SELECT locator AS key,revision AS version,j.last AS markdown FROM job_documents d JOIN research_jobs j ON d.job=j.id WHERE d.job=? AND j.status='completed'",
				job,
			)
			.toArray()[0];
	}
	latest(key: string) {
		return this.sql
			.exec<{ job: string; thread: string; goal: string; revision: number; markdown: string }>(
				"SELECT d.job,j.thread,j.goal,d.revision,j.last AS markdown FROM job_documents d JOIN research_jobs j ON j.id=d.job WHERE locator=? AND j.status='completed' ORDER BY revision DESC LIMIT 1",
				key,
			)
			.toArray()[0];
	}
	target(thread: string, ref: DocumentRef) {
		const row = this.latest(ref.key);
		if (
			row?.thread === thread &&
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
		if (existing) return existing;
		const prior = this.prior(job);
		const ref = job.workflow && workflow(job.workflow).update;
		const key = ref ? ref.key : crypto.randomUUID();
		const version = (prior?.revision ?? 0) + 1;
		this.sql.exec(
			"INSERT INTO job_documents(job,parent,locator,revision) VALUES(?,?,?,?)",
			job.id,
			prior?.job ?? null,
			key,
			version,
		);
		return { key, version };
	}
}
