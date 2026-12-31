import {
	type ConversationThread,
	type NextAction,
	type OpenAction,
	type OpenStatus,
	archiveAfter,
	keywords,
	threadLifetime,
} from "../../domain/threads/thread";
import { ResearchJobs } from "./research-jobs";
import { installSavedJobs } from "./saved-jobs";
import { installOnce } from "./schema-steps";
import { installSpaceLinks } from "./space-links";
import { WebTopics } from "./web-topics";

export class ThreadRepository {
	readonly jobs: ResearchJobs;
	readonly webTopics: WebTopics;
	constructor(protected readonly sql: SqlStorage) {
		sql.exec(
			"CREATE TABLE IF NOT EXISTS threads(id TEXT PRIMARY KEY,title TEXT NOT NULL DEFAULT '',summary TEXT NOT NULL DEFAULT '',status TEXT NOT NULL DEFAULT 'active',created_at INTEGER NOT NULL,last_message_at INTEGER NOT NULL,summarized_through INTEGER NOT NULL DEFAULT 0,version INTEGER NOT NULL DEFAULT 1)",
		);
		sql.exec("CREATE INDEX IF NOT EXISTS threads_recent ON threads(last_message_at)");
		// Keep provenance after the original text expires. Only deletion of the topic removes this mapping.
		sql.exec(
			"CREATE TABLE IF NOT EXISTS thread_sources(message_id TEXT PRIMARY KEY, thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE, summarized INTEGER NOT NULL DEFAULT 0)",
		);
		sql.exec("CREATE INDEX IF NOT EXISTS sources_by_thread ON thread_sources(thread)");
		sql.exec(
			"CREATE TABLE IF NOT EXISTS thread_actions(thread TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,source TEXT NOT NULL REFERENCES thread_sources(message_id) ON DELETE CASCADE,action TEXT NOT NULL,owner TEXT,revisitAt INTEGER)",
		);
		installOnce(sql, "thread-action-revision-title", () => {
			if (
				!sql
					.exec("SELECT 1 FROM pragma_table_info('thread_actions') WHERE name='revisionTitle'")
					.toArray().length
			)
				sql.exec("ALTER TABLE thread_actions ADD COLUMN revisionTitle TEXT");
			return undefined;
		});
		sql.exec(`CREATE TABLE IF NOT EXISTS action_occurrences(thread TEXT PRIMARY KEY REFERENCES thread_actions(thread) ON DELETE CASCADE,
 source TEXT NOT NULL REFERENCES thread_sources(message_id) ON DELETE CASCADE, occurrence TEXT NOT NULL, moment TEXT NOT NULL, changes INTEGER NOT NULL DEFAULT 0)`);
		this.webTopics = new WebTopics(sql);
		this.jobs = new ResearchJobs(sql);
		installSavedJobs(sql);
		installSpaceLinks(sql);
	}
	protected attach(id: string, thread: string) {
		this.sql.exec(
			`INSERT INTO threads(id,created_at,last_message_at) SELECT ?,at,at FROM family_messages WHERE id=? ON CONFLICT(id) DO UPDATE SET last_message_at=max(last_message_at,excluded.last_message_at), created_at=min(created_at,excluded.created_at), status='active',version=version+1`,
			thread,
			id,
		);
		this.sql.exec("INSERT INTO thread_sources(message_id,thread) VALUES(?,?)", id, thread);
	}
	summaryBefore(id: string, at: number) {
		const t = this.get(id);
		return t && t.summarized_through <= at ? t.summary : "";
	}
	byPrefix(key: string) {
		const rows = this.sql
			.exec<ConversationThread>("SELECT * FROM threads WHERE substr(id,1,8)=? LIMIT 2", key)
			.toArray();
		return rows.length === 1 ? rows[0] : undefined;
	}
	get(id: string) {
		return this.sql.exec<ConversationThread>("SELECT * FROM threads WHERE id=?", id).toArray()[0];
	}
	list(query: string, limit: number, offset = 0) {
		return this.sql
			.exec<ConversationThread>(
				"SELECT * FROM threads WHERE instr(lower(title||' '||summary),lower(?))>0 ORDER BY last_message_at DESC,id LIMIT ? OFFSET ?",
				query,
				limit,
				offset,
			)
			.toArray();
	}
	recent(before: number) {
		return this.sql
			.exec<{ id: string }>(
				"SELECT id FROM threads WHERE last_message_at<=? ORDER BY last_message_at DESC,id LIMIT 5",
				before,
			)
			.toArray()
			.map((t) => t.id);
	}
	candidates(before: number, text: string, related: string[], anchor?: string) {
		const terms = keywords(text);
		const match = terms.map(() => "(instr(lower(t.title||' '||t.summary),?)>0)").join("+") || "0";
		return this.sql
			.exec<ConversationThread & { score: number }>(
				`SELECT t.*, ( ${match} )*4
			+ CASE WHEN t.id=? THEN 3 ELSE 0 END
			+ 2* (t.status='waiting' OR EXISTS (SELECT 1 FROM thread_actions a WHERE a.thread=t.id))
			+ (t.id IN (SELECT thread FROM thread_members WHERE message_id IN (SELECT value FROM json_each(?)))) AS score
			FROM threads t WHERE t.last_message_at<=? ORDER BY score DESC,t.id LIMIT 9`,
				...terms,
				anchor ?? null,
				JSON.stringify(related),
				before,
			)
			.toArray();
	}
	action(thread: string) {
		return this.sql
			.exec<NextAction>(
				"SELECT source,action,owner,revisitAt,revisionTitle FROM thread_actions WHERE thread=?",
				thread,
			)
			.toArray()[0];
	}
	observeAction(t: OpenAction, occurrence: string, moment: string) {
		this.sql.exec(
			`INSERT OR IGNORE INTO action_occurrences(thread,source,occurrence,moment)
 SELECT a.thread,a.source,?,? FROM thread_actions a JOIN threads t ON a.thread=t.id
 WHERE a.thread=? AND a.source=? AND t.version=?`,
			occurrence,
			moment,
			t.thread,
			t.source,
			t.version,
		);
		const prior = this.sql
			.exec<{ moment: string; changes: number }>(
				"SELECT moment,changes FROM action_occurrences WHERE thread=? AND source=? AND occurrence=?",
				t.thread,
				t.source,
				occurrence,
			)
			.toArray()[0];
		if (!prior) return;
		const changed = prior.moment !== moment;
		return { changed, sequence: prior.changes + Number(changed) };
	}
	openActions(now: number) {
		return this.sql
			.exec<OpenAction>(
				`SELECT a.*,t.version,m.at,m.event_id AS sourceEvent,o.occurrence AS occurrenceRef FROM thread_actions a
 LEFT JOIN action_occurrences o ON o.thread=a.thread AND o.source=a.source JOIN threads t ON a.thread=t.id JOIN family_messages m ON a.source=m.id
 WHERE t.status IN ('active','waiting') AND m.at>? AND m.at<=?
 AND NOT EXISTS (SELECT 1 FROM thread_sources s JOIN family_messages f ON s.message_id=f.id WHERE s.thread=t.id AND s.summarized=0 AND f.role='user' AND f.id NOT LIKE 'postback:%')
 ORDER BY a.revisitAt IS NULL,a.revisitAt,m.at DESC LIMIT 32`,
				now - archiveAfter,
				now,
			)
			.toArray();
	}
	private updateAction(id: string, next: NextAction | null) {
		this.sql.exec("DELETE FROM thread_actions WHERE thread=?", id);
		if (!next) return;
		this.sql.exec(
			`INSERT INTO thread_actions(thread,source,action,owner,revisitAt,revisionTitle)
 SELECT s.thread,m.id,?,?,?,? FROM thread_sources s JOIN family_messages m ON m.id=s.message_id JOIN threads t ON t.id=s.thread
 WHERE s.thread=? AND m.id=? AND m.role='user' AND m.id NOT LIKE 'postback:%' AND t.status IN ('active','waiting')
 AND NOT EXISTS (SELECT 1 FROM thread_sources r JOIN family_messages later ON later.id=r.message_id WHERE r.thread=s.thread AND r.summarized=1 AND later.role='user' AND later.at>m.at AND later.id NOT LIKE 'postback:%')`,
			next.action,
			next.owner,
			next.revisitAt,
			next.revisionTitle ?? null,
			id,
			next.source,
		);
	}
	organize(
		id: string,
		summary: string,
		title: string,
		status: OpenStatus,
		through: number,
		next?: NextAction | null | "keep",
	) {
		// A delayed batch cannot supersede a later family decision already summarized.
		if (
			this.sql
				.exec(
					`SELECT 1 FROM thread_sources s JOIN family_messages m ON m.id=s.message_id
 WHERE s.thread=? AND s.summarized=1 AND m.role='user' AND m.at>? AND m.id NOT LIKE 'postback:%' LIMIT 1`,
					id,
					through,
				)
				.toArray().length
		)
			return;
		this.sql.exec(
			"UPDATE threads SET summary=?,title=?,status=CASE WHEN status='archived' THEN status WHEN last_message_at>? THEN 'active' ELSE ? END,summarized_through=max(summarized_through,?),version=version+1 WHERE id=?",
			summary,
			title,
			through,
			status,
			through,
			id,
		);
		if (status === "resolved") this.updateAction(id, null);
		else if (next !== undefined && next !== "keep") this.updateAction(id, next);
	}
	sources(thread: string) {
		return this.sql
			.exec<{ message_id: string }>("SELECT message_id FROM thread_sources WHERE thread=?", thread)
			.toArray()
			.map((row) => row.message_id);
	}
	invalidateSource(id: string) {
		this.jobs.spaces.forget("message", id);
		this.sql.exec(
			"DELETE FROM thread_actions WHERE thread=(SELECT thread FROM thread_sources WHERE message_id=?)",
			id,
		);
		this.sql.exec(
			"UPDATE threads SET title='',summary='',status=CASE WHEN status='archived' THEN status ELSE 'active' END,summarized_through=0,version=version+1 WHERE id=(SELECT thread FROM thread_sources WHERE message_id=?)",
			id,
		);
		this.sql.exec(
			"UPDATE thread_sources SET summarized=0 WHERE thread=(SELECT thread FROM thread_sources WHERE message_id=?)",
			id,
		);
		this.sql.exec(
			"DELETE FROM threads WHERE id=(SELECT thread FROM thread_sources WHERE message_id=?) AND NOT EXISTS(SELECT 1 FROM thread_sources WHERE thread=threads.id AND message_id!=?) AND NOT EXISTS(SELECT 1 FROM research_jobs WHERE thread=threads.id AND source IS NULL)",
			id,
			id,
		);
		this.sql.exec("DELETE FROM thread_sources WHERE message_id=?", id);
	}
	remove(id: string) {
		this.jobs.spaces.forget("thread", id);
		this.sql.exec("DELETE FROM threads WHERE id=?", id);
	}
	pruneThreads(now: number) {
		this.sql.exec(
			"DELETE FROM thread_actions WHERE source NOT IN (SELECT id FROM family_messages WHERE at>?)",
			now - archiveAfter,
		);
		this.sql.exec(
			"DELETE FROM expiring_threads WHERE last_message_at<? AND NOT EXISTS(SELECT 1 FROM research_jobs WHERE thread=expiring_threads.id AND status IN ('scheduled','running','waiting','planned','working'))",
			now - threadLifetime,
		);
		this.sql.exec(
			"UPDATE threads SET status='archived',version=version+1 WHERE last_message_at<? AND status!='archived'",
			now - archiveAfter,
		);
	}
}
