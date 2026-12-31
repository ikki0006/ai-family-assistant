import type { Destination } from "../../application/ports/spaces";
import type { Notice } from "../../domain/jobs/document-edit";
import {
	type ResearchJob,
	type ResearchPlan,
	nextRun,
	publicStatus,
	validPlan,
} from "../../domain/jobs/research";
import { type Workflow, workflow } from "../../domain/jobs/workflow";
import { DocumentWatches } from "./document-watches";
import { installOnce } from "./schema-steps";
import { SpaceStore } from "./space-store";
import { WebLibrary } from "./web-library";

import { JobDocuments } from "./job-documents";
import { ReportStorage } from "./report-storage";
export class ResearchJobs {
	readonly documents: JobDocuments;
	readonly reports: ReportStorage;
	readonly library: WebLibrary;
	readonly watches: DocumentWatches;
	readonly spaces: SpaceStore;
	recentWork(thread: string, since: number, source: string) {
		return this.sql
			.exec<{ id: string; goal: string; version: number; source: string | null }>(
				`SELECT id,goal,version,source FROM research_jobs
 WHERE thread=? AND status='completed' AND checked>=? AND workflow IS NOT NULL
 AND json_extract(workflow,'$.notice') IS NULL ORDER BY CASE WHEN source=? THEN 0 ELSE 1 END,checked DESC,id LIMIT 5`,
				thread,
				since,
				source,
			)
			.toArray();
	}
	history(id: string) {
		return this.sql
			.exec<{ at: number; outcome: "reported" | "quiet" | "retry" | "failed" }>(
				"SELECT at,outcome FROM research_runs WHERE job=? ORDER BY version DESC LIMIT 10",
				id,
			)
			.toArray();
	}
	related(job: ResearchJob) {
		return this.sql
			.exec<{ goal: string; checked: number; last: string }>(
				`SELECT goal,checked,last FROM research_jobs
 WHERE thread=? AND id<>? AND checked IS NOT NULL AND status IN ('scheduled','completed','planned')
 ORDER BY checked DESC LIMIT 3`,
				job.thread,
				job.id,
			)
			.toArray();
	}
	current(job: ResearchJob) {
		return (
			this.sql
				.exec(
					"SELECT 1 FROM research_jobs WHERE id=? AND version=? AND status IN ('running','working')",
					job.id,
					job.version,
				)
				.toArray().length === 1
		);
	}
	hasSource(source: string) {
		return this.sql.exec("SELECT 1 FROM research_jobs WHERE source=?", source).toArray().length > 0;
	}
	canSuggest(thread: string, now: number) {
		return (
			!this.sql.exec("SELECT 1 FROM job_suggestions WHERE at>? LIMIT 1", now - 86400000).toArray()
				.length && this.topicAvailable(thread, now)
		);
	}
	topicAvailable(thread: string, now: number) {
		return !this.sql
			.exec(
				`SELECT 1 FROM job_suggestions WHERE thread=? AND until_at>?
 UNION ALL SELECT 1 FROM research_jobs WHERE thread=? AND status IN ('scheduled','planned','running','working','waiting') LIMIT 1`,
				thread,
				now,
				thread,
			)
			.toArray().length;
	}
	suggested(thread: string, now: number) {
		this.sql.exec(
			"INSERT OR REPLACE INTO job_suggestions(thread,at,until_at) VALUES(?,?,?)",
			thread,
			now,
			now + 7 * 86400000,
		);
	}
	dismiss(thread: string, now: number) {
		this.sql.exec(
			"UPDATE job_suggestions SET until_at=? WHERE thread=?",
			now + 30 * 86400000,
			thread,
		);
	}
	constructor(private sql: SqlStorage) {
		sql.exec(
			"CREATE TABLE IF NOT EXISTS job_suggestions(thread TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,at INTEGER NOT NULL,until_at INTEGER NOT NULL)",
		);
		sql.exec(`CREATE TABLE IF NOT EXISTS research_jobs(
 id TEXT PRIMARY KEY, thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
 source TEXT UNIQUE REFERENCES thread_sources(message_id) ON DELETE CASCADE,
 goal TEXT NOT NULL, query TEXT NOT NULL, due INTEGER NOT NULL, remaining INTEGER NOT NULL,
 status TEXT NOT NULL DEFAULT 'scheduled', version INTEGER NOT NULL DEFAULT 1,
 attempts INTEGER NOT NULL DEFAULT 0, available INTEGER NOT NULL,
 last TEXT NOT NULL DEFAULT '', checked INTEGER, pending TEXT,extra_query TEXT,workflow TEXT)`);
		installOnce(sql, "job-origin", () => {
			if (
				!sql.exec("SELECT 1 FROM pragma_table_info('research_jobs') WHERE name='origin'").toArray()
					.length
			)
				sql.exec("ALTER TABLE research_jobs ADD COLUMN origin TEXT");
			return undefined;
		});
		this.documents = new JobDocuments(sql);
		installOnce(sql, "job-columns", () => {
			if (
				!sql
					.exec("SELECT 1 FROM pragma_table_info('research_jobs') WHERE name='extra_query'")
					.toArray().length
			)
				sql.exec("ALTER TABLE research_jobs ADD COLUMN extra_query TEXT");
			if (
				!sql
					.exec("SELECT 1 FROM pragma_table_info('research_jobs') WHERE name='workflow'")
					.toArray().length
			) {
				sql.exec("DROP TRIGGER IF EXISTS research_run");
				sql.exec("ALTER TABLE research_jobs ADD COLUMN workflow TEXT");
			}
			return undefined;
		});
		sql.exec("CREATE INDEX IF NOT EXISTS research_due ON research_jobs(status,available)");
		sql.exec(
			"CREATE TABLE IF NOT EXISTS research_runs(job TEXT NOT NULL REFERENCES research_jobs(id) ON DELETE CASCADE,version INTEGER NOT NULL,at INTEGER NOT NULL,outcome TEXT NOT NULL, PRIMARY KEY(job,version))",
		);
		sql.exec(
			"CREATE TABLE IF NOT EXISTS research_keys(request_key TEXT PRIMARY KEY,request TEXT NOT NULL,job TEXT NOT NULL REFERENCES research_jobs(id) ON DELETE CASCADE)",
		);
		sql.exec(
			"CREATE TABLE IF NOT EXISTS research_deleted_keys(digest TEXT PRIMARY KEY,removed INTEGER NOT NULL)",
		);
		sql.exec(
			"CREATE TRIGGER IF NOT EXISTS research_deleted AFTER DELETE ON research_keys BEGIN INSERT OR REPLACE INTO research_deleted_keys VALUES(OLD.request_key,unixepoch()); END",
		);
		sql.exec(
			"CREATE TRIGGER IF NOT EXISTS research_created AFTER INSERT ON research_jobs BEGIN UPDATE threads SET version=version+1 WHERE id=NEW.thread; END",
		);
		// Record only committed transitions, including lease recovery after an interrupted execution.
		sql.exec(
			`CREATE TRIGGER IF NOT EXISTS clear_workflow AFTER UPDATE OF status ON research_jobs WHEN NEW.workflow IS NOT NULL AND NEW.status IN ('completed','failed','cancelled') BEGIN UPDATE research_jobs SET workflow=json_set(NEW.workflow,'$.results',json('[]')),pending=NULL WHERE id=NEW.id; END`,
		);
		sql.exec(`CREATE TRIGGER IF NOT EXISTS research_run AFTER UPDATE ON research_jobs
WHEN OLD.status IN ('running','working') AND NEW.version>OLD.version AND NEW.status!='cancelled' AND (NEW.workflow IS NULL OR NEW.status IN ('completed','failed') OR NEW.attempts>0)
BEGIN
INSERT INTO research_runs VALUES(NEW.id,NEW.version,
CASE WHEN NEW.attempts=0 THEN NEW.checked ELSE unixepoch()*1000 END,
CASE WHEN NEW.status='failed' THEN 'failed' WHEN NEW.attempts>0 THEN 'retry'
WHEN OLD.pending IS NOT NULL THEN 'reported' ELSE 'quiet' END);
END`);
		this.reports = new ReportStorage(sql);
		this.spaces = new SpaceStore(sql);
		this.watches = new DocumentWatches(sql, this.documents);
		this.library = new WebLibrary(sql, this.reports);
	}
	private validRestore({ restore, update, steps }: ResearchPlan) {
		if (!restore) return true;
		if (!update || !steps) return false;
		const old = this.spaces.restore(update.key, restore.version);
		return !!old && !old.identical && old.source === restore.source;
	}
	private prepare(
		thread: string,
		plan: ResearchPlan,
		now: number,
		destination?: Destination,
	): { error: string } | { raw: string | null } {
		if (destination && (!plan.steps || plan.update || !this.spaces.valid(destination)))
			return { error: "保存先が変わりました。もう一度依頼してください。" };
		if (plan.revise || (!plan.steps && plan.update && !plan.update.space))
			return { error: "更新する資料を選んでください。" };
		const prior = plan.update && this.documents.target(thread, plan.update);
		if (plan.update && !prior)
			return { error: "資料が更新または削除されました。最新の内容を確認してください。" };
		if (!validPlan(plan, now)) return { error: "開始日時を未来の日本時間で指定し直してください。" };
		if (!this.validRestore(plan)) return { error: "復元する版を確認し直してください。" };
		const update = prior ? { ...plan.update, parent: prior.job } : undefined;
		return {
			raw: plan.steps
				? JSON.stringify({
						restore: plan.restore,
						update,
						verify: plan.verify,
						steps: plan.steps,
						results: [],
					})
				: null,
		};
	}
	create(
		thread: string,
		source: string,
		plan: ResearchPlan,
		now: number,
		destination?: Destination,
		origin: "family" | "assistant" = "family",
	) {
		const prepared = this.prepare(thread, plan, now, destination);
		if ("error" in prepared) return prepared.error;
		const due = plan.steps ? now : Date.parse(plan.at);
		const id = crypto.randomUUID();
		const result = this.sql.exec(
			`INSERT OR IGNORE INTO research_jobs(id,thread,source,goal,query,extra_query,workflow,due,remaining,available,status,origin)
 SELECT ?,thread,message_id,?,?,?,?,?,?,?,?,? FROM thread_sources WHERE thread=? AND message_id=? AND
 (SELECT count(*) FROM research_jobs WHERE status IN ('scheduled','running','waiting','planned','working'))<10`,
			id,
			plan.goal,
			plan.query,
			plan.extraQuery ?? null,
			prepared.raw,
			due,
			plan.days,
			due,
			plan.steps ? "planned" : "scheduled",
			plan.days > 1 ? "recurring" : origin,
			thread,
			source,
		);
		if (result.rowsWritten && plan.update && !plan.steps) this.watches.add(id, plan.update);
		if (result.rowsWritten && destination) this.spaces.reserve(id, destination, now);
		return result.rowsWritten
			? plan.steps
				? "引き受けました。進み具合は「おしごと」で確認できます。"
				: "調査を予約しました。結果はこのグループにお送りします。"
			: "登録できませんでした。元の発言と予約件数（上限10件）を確認してください。";
	}
	retryRevision(
		thread: string,
		source: string,
		retry: { id: string; version: number },
		plan: ResearchPlan,
		now: number,
	) {
		if (
			!plan.steps ||
			!plan.update?.space ||
			!this.documents.target(thread, plan.update) ||
			!validPlan(plan, now)
		)
			return "対象の資料を確認し直してください。";
		const result = this.sql.exec(
			`UPDATE research_jobs SET status='planned',version=version+1,attempts=0,available=?,due=?,workflow=?
 WHERE id=? AND version=? AND thread=? AND source=? AND status='failed' AND json_extract(workflow,'$.update.key')=?
 AND (SELECT count(*) FROM research_jobs WHERE status IN ('scheduled','running','waiting','planned','working'))<10`,
			now,
			now,
			JSON.stringify({
				round: retry.version,
				update: plan.update,
				verify: plan.verify,
				steps: plan.steps,
				results: [],
			}),
			retry.id,
			retry.version,
			thread,
			source,
			plan.update.key,
		);
		return result.rowsWritten
			? "最新版からの更新を引き受けました。"
			: "依頼の状態が変わりました。もう一度確認してください。";
	}
	private registrationTarget(thread: string | undefined, plan: ResearchPlan) {
		const update = plan.update;
		if (!update) return { thread, plan };
		const head = this.documents.latest(update.key);
		if (!head || head.revision !== update.version || (thread && head.thread !== thread))
			throw Error("Stale document");
		if (head.thread) return { thread: head.thread, plan };
		if (!head.space) throw Error("Expired document");
		return {
			thread,
			plan: { ...plan, update: { ...update, parent: head.job, space: head.space } },
		};
	}
	// The DO wraps registration and the topic creation in one SQLite transaction.
	register(key: string, thread: string | undefined, plan: ResearchPlan, now: number) {
		if (this.sql.exec("SELECT 1 FROM research_deleted_keys WHERE digest=?", key).toArray().length)
			throw new Error("Deleted request");
		const request = registrationKey(thread, plan);
		const existing = this.sql
			.exec<{ id: string; thread: string; request: string }>(
				"SELECT j.id,j.thread,k.request FROM research_keys k JOIN research_jobs j ON j.id=k.job WHERE k.request_key=?",
				key,
			)
			.toArray()[0];
		if (existing) {
			if (existing.request !== request) throw new Error("Conflicting key");
			return { id: existing.id, thread: existing.thread };
		}
		const target = this.registrationTarget(thread, plan);
		const topic = target.thread ?? crypto.randomUUID();
		const destination = plan.space
			? (this.spaces.named(plan.space) ?? { title: plan.space })
			: undefined;
		const prepared = this.prepare(topic, target.plan, now, destination);
		if ("error" in prepared) throw new Error(prepared.error);
		if (!target.thread)
			this.sql.exec(
				"INSERT INTO threads(id,title,created_at,last_message_at)VALUES(?,?,?,?)",
				topic,
				plan.goal.slice(0, 40),
				now,
				now,
			);
		const due = plan.steps ? now : Date.parse(plan.at);
		const id = crypto.randomUUID();
		const created = this.sql.exec(
			`INSERT INTO research_jobs(id,thread,goal,query,extra_query,workflow,due,remaining,available,status,origin)
 SELECT ?,id,?,?,?,?,?,?,?,?,? FROM threads WHERE id=? AND
 (SELECT count(*) FROM research_jobs WHERE status IN ('scheduled','running','waiting','planned','working'))<10`,
			id,
			plan.goal,
			plan.query,
			plan.extraQuery ?? null,
			prepared.raw,
			due,
			plan.days,
			due,
			plan.steps ? "planned" : "scheduled",
			plan.days > 1 ? "recurring" : "family",
			topic,
		);
		if (!created.rowsWritten) throw new Error("Unavailable");
		if (destination) this.spaces.reserve(id, destination, now);
		this.sql.exec("INSERT INTO research_keys VALUES(?,?,?)", key, request, id);
		return { id, thread: topic };
	}
	list(thread?: string) {
		return this.sql
			.exec<ResearchJob>(
				`SELECT * FROM research_jobs WHERE (? IS NULL OR thread=?) ORDER BY status IN ('scheduled','running','waiting','planned','working') DESC,due DESC LIMIT 30`,
				thread ?? null,
				thread ?? null,
			)
			.toArray()
			.map((row) => ({ ...row, status: publicStatus(row.status) }));
	}
	cancel(id: string, version: number) {
		return (
			this.sql.exec(
				"UPDATE research_jobs SET status='cancelled',version=version+1,pending=NULL WHERE id=? AND version=? AND status IN ('scheduled','running','waiting','planned','working')",
				id,
				version,
			).rowsWritten > 0
		);
	}
	checkpoint(job: ResearchJob, state: Workflow, now = Date.now()) {
		return (
			this.sql.exec(
				"UPDATE research_jobs SET workflow=?,available=? WHERE id=? AND version=? AND status IN ('running','working')",
				JSON.stringify(state),
				now + 300000,
				job.id,
				job.version,
			).rowsWritten > 0
		);
	}
	pause(job: ResearchJob, until: number, ask: boolean) {
		this.sql.exec(
			"UPDATE research_jobs SET status=?,attempts=0,available=?,version=version+1 WHERE id=? AND version=? AND status IN ('running','working')",
			ask ? "waiting" : "planned",
			until,
			job.id,
			job.version,
		);
	}
	resume(id: string, index: number, choice: number, now: number, round?: number) {
		const row = this.sql
			.exec<{ workflow: string }>(
				"SELECT workflow FROM research_jobs WHERE id=? AND status='waiting' AND available>?",
				id,
				now,
			)
			.toArray()[0];
		if (!row) return false;
		const state = workflow(row.workflow);
		const step = state.steps[index];
		if (state.round !== round || state.results.length !== index || step?.kind !== "ask")
			return false;
		const answer = step.choices[choice];
		if (!answer) return false;
		state.results.push(answer);
		this.sql.exec(
			"UPDATE research_jobs SET workflow=?,status='planned',available=?,version=version+1 WHERE id=?",
			JSON.stringify(state),
			now,
			id,
		);
		return true;
	}
	due(now: number) {
		this.sql.exec(
			"UPDATE research_jobs SET status='failed',version=version+1 WHERE status='waiting' AND available<=?",
			now,
		);
		this.sql.exec("DELETE FROM research_deleted_keys WHERE removed < unixepoch()-2592000");
		this.sql.exec(
			"UPDATE research_jobs SET status='failed',version=version+1 WHERE status IN ('running','working') AND available<=? AND attempts>=3",
			now,
		);
		return this.sql
			.exec<{ id: string; version: number }>(
				"SELECT id,version FROM research_jobs WHERE status IN ('scheduled','running','planned','working') AND available<=? ORDER BY available LIMIT 10",
				now,
			)
			.toArray();
	}
	claim(id: string, version: number, now: number) {
		return this.sql
			.exec<ResearchJob>(
				`UPDATE research_jobs SET status=CASE WHEN workflow IS NULL THEN 'running' ELSE 'working' END,available=?,attempts=attempts+1,version=version+1
 WHERE id=? AND version=? AND available<=? AND attempts<3 AND status IN ('scheduled','running','planned','working') RETURNING *`,
				now + 300000,
				id,
				version,
				now,
			)
			.toArray()[0];
	}
	// Persist the outcome with the pending delivery so retries never publish a notice as a document.
	stageNotice(job: ResearchJob, reason: Notice, text: string) {
		return (
			this.sql.exec(
				"UPDATE research_jobs SET workflow=json_set(workflow,'$.notice',?),pending=? WHERE id=? AND version=? AND status='working' AND NOT EXISTS(SELECT 1 FROM job_documents WHERE job=research_jobs.id)",
				reason,
				text,
				job.id,
				job.version,
			).rowsWritten > 0
		);
	}
	finishNotice(job: ResearchJob, reason: Notice, text: string, now: number) {
		this.sql.exec(
			`UPDATE research_jobs SET status=?,remaining=0,attempts=0,last=?,checked=?,pending=NULL,version=version+1
 WHERE id=? AND version=? AND status='working' AND json_extract(workflow,'$.notice')=? AND pending=?`,
			reason === "unchanged" ? "completed" : "failed",
			text,
			now,
			job.id,
			job.version,
			reason,
			text,
		);
	}
	stage(job: ResearchJob, text: string) {
		return (
			this.sql.exec(
				"UPDATE research_jobs SET pending=? WHERE id=? AND version=? AND status IN ('running','working')",
				text,
				job.id,
				job.version,
			).rowsWritten > 0
		);
	}
	finish(job: ResearchJob, summary: string, now: number) {
		if (job.workflow && this.current(job)) this.documents.prior(job);
		const { due, remaining } = nextRun(job, now);
		this.sql.exec(
			`UPDATE research_jobs SET status=?,remaining=?,due=?,available=?,attempts=0,last=?,checked=?,pending=NULL,version=version+1
 WHERE id=? AND version=? AND status IN ('working','running')
 AND (workflow IS NULL OR EXISTS(SELECT 1 FROM job_documents WHERE job=research_jobs.id))`,
			remaining ? "scheduled" : "completed",
			remaining,
			remaining ? due : job.due,
			due,
			summary,
			now,
			job.id,
			job.version,
		);
	}
	fail(job: ResearchJob, now: number) {
		this.sql.exec(
			"UPDATE research_jobs SET status=?,available=?,version=version+1 WHERE id=? AND version=?",
			job.attempts >= 3 ? "failed" : job.workflow ? "planned" : "scheduled",
			now + 300000,
			job.id,
			job.version,
		);
	}
}

function registrationKey(thread: string | undefined, plan: ResearchPlan) {
	return JSON.stringify([
		thread,
		plan.goal,
		plan.query,
		plan.at,
		plan.days,
		...(plan.verify ? [plan.verify] : []),
		...(plan.extraQuery ? [plan.extraQuery] : []),
		...(plan.steps ? [plan.steps] : []),
		...(plan.space || plan.update ? [{ space: plan.space, update: plan.update }] : []),
	]);
}
