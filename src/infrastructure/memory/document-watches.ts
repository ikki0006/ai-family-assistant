import type { ResearchJob } from "../../domain/jobs/research";
import type { DocumentRef } from "../../domain/jobs/workflow";
import type { JobDocuments } from "./job-documents";

type Watch = { key: string; version: number; space: string; parent: string };
export class DocumentWatches {
	constructor(
		private sql: SqlStorage,
		private documents: JobDocuments,
	) {
		sql.exec(`CREATE TABLE IF NOT EXISTS document_watches(
 job TEXT PRIMARY KEY REFERENCES research_jobs(id) ON DELETE CASCADE,
 locator TEXT NOT NULL REFERENCES documents(locator) ON DELETE CASCADE,
 space TEXT NOT NULL,revision INTEGER NOT NULL,parent TEXT NOT NULL,delivery TEXT)`);
		sql.exec("CREATE INDEX IF NOT EXISTS watched_document ON document_watches(locator)");
		sql.exec(`CREATE TABLE IF NOT EXISTS watch_publications(
 job TEXT NOT NULL,version INTEGER NOT NULL,source TEXT NOT NULL UNIQUE REFERENCES document_revisions(source_job) ON DELETE CASCADE,
 delivery TEXT NOT NULL,PRIMARY KEY(job,version),FOREIGN KEY(job,version) REFERENCES research_runs(job,version) ON DELETE CASCADE)`);
		sql.exec(`CREATE TRIGGER IF NOT EXISTS watch_registered AFTER INSERT ON document_watches
 BEGIN UPDATE space_clock SET version=version+1; END`);
		// A manual change or another watch supersedes the approved chain, including any outstanding lease.
		sql.exec(`CREATE TRIGGER IF NOT EXISTS stop_other_watches AFTER INSERT ON document_revisions BEGIN
 UPDATE research_jobs SET status='cancelled',pending=NULL,version=version+1
 WHERE status IN ('running','scheduled') AND id IN
 (SELECT job FROM document_watches WHERE locator=NEW.locator AND NEW.source_job!='watch:'||job||':'||NEW.run_version);
 END`);
		// The run, immutable edition and link are committed by the same statement, only after LINE delivery.
		sql.exec(`CREATE TRIGGER IF NOT EXISTS publish_watch AFTER INSERT ON research_runs
 WHEN NEW.outcome='reported' AND EXISTS(SELECT 1 FROM document_watches WHERE job=NEW.job)
 BEGIN
 INSERT INTO document_revisions(locator,revision,source_job,run_version,parent_job,created_at,goal,markdown)
 SELECT w.locator,w.revision+1,'watch:'||NEW.job||':'||NEW.version,NEW.version,w.parent,NEW.at,
 '定期調査 · '||j.goal,r.markdown||char(10,10)||'## '||date(NEW.at/1000,'unixepoch','+9 hours')||' の追記'||char(10,10)||j.last
 FROM document_watches w JOIN research_jobs j ON j.id=w.job JOIN document_revisions r ON r.source_job=w.parent
 JOIN documents d ON d.locator=w.locator AND d.space=w.space
 WHERE w.job=NEW.job AND w.delivery IS NOT NULL AND r.locator=w.locator AND r.revision=w.revision;
 INSERT INTO watch_publications SELECT NEW.job,NEW.version,'watch:'||NEW.job||':'||NEW.version,delivery FROM document_watches WHERE job=NEW.job;
 INSERT INTO revision_sources SELECT 'watch:'||NEW.job||':'||NEW.version,thread,source FROM research_jobs WHERE id=NEW.job;
 UPDATE document_watches SET parent='watch:'||NEW.job||':'||NEW.version,revision=revision+1,delivery=NULL WHERE job=NEW.job;
 END`);
	}
	add(job: string, ref: DocumentRef) {
		if (!ref.space || !ref.parent) throw Error("Missing approval");
		this.sql.exec(
			"INSERT INTO document_watches(job,locator,space,revision,parent) VALUES(?,?,?,?,?)",
			job,
			ref.key,
			ref.space,
			ref.version,
			ref.parent,
		);
	}
	get(job: string) {
		return this.sql
			.exec<Watch>(
				"SELECT locator AS key,revision AS version,space,parent FROM document_watches WHERE job=?",
				job,
			)
			.toArray()[0];
	}
	prior(job: ResearchJob) {
		const watch = this.get(job.id);
		if (!watch) return;
		const row = this.documents.target(job.thread, watch);
		if (!row) throw Error("Stale watch");
		return { watch, markdown: row.markdown };
	}
	stage(job: ResearchJob) {
		const found = this.prior(job);
		if (!found) return;
		const { key, version } = found.watch;
		if (
			this.sql
				.exec(
					`SELECT 1 FROM job_documents WHERE locator=? AND revision>? UNION ALL SELECT 1 FROM document_watches w JOIN research_jobs j ON j.id=w.job WHERE w.locator=? AND w.job!=? AND w.delivery IS NOT NULL AND j.status IN ('running','scheduled')`,
					key,
					version,
					key,
					job.id,
				)
				.toArray().length
		)
			throw Error("Edition reserved");
		this.sql.exec(
			"UPDATE document_watches SET delivery=? WHERE job=?",
			`research:${job.id}:${job.due}`,
			job.id,
		);
		return { key, version: version + 1 };
	}
}
