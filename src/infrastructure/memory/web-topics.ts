import type { ConversationMessage } from "../../application/conversation/conversation";
import type { Topic, TopicPage, TopicQuery } from "../../application/ports/library";
import { rawLifetime, threadLifetime } from "../../domain/threads/thread";

import { pageSources } from "./reply-targets";

type Index = Pick<ConversationMessage, "id" | "role" | "day"> & { at: number };
type Reader = (row: Index) => Promise<ConversationMessage | undefined>;
type Header = Topic & { id: string; summary: string };
const size = 10;
const topics = `SELECT t.id,w.ref,t.title,t.summary,t.last_message_at AS updated,
 (SELECT count(*) FROM research_jobs j WHERE j.thread=t.id) AS count
 FROM threads t JOIN web_topics w ON w.thread=t.id
 WHERE (t.last_message_at>=? OR EXISTS(SELECT 1 FROM research_jobs j WHERE j.thread=t.id AND j.status IN ('scheduled','running','waiting','planned','working')))`;
const messages = `SELECT m.id,m.role,m.day,m.at FROM thread_sources s JOIN family_messages m ON m.id=s.message_id
 WHERE s.thread=? AND m.at>=? AND m.at>(SELECT reset_at FROM family_meta WHERE id=1)
 AND NOT EXISTS(SELECT 1 FROM family_tombstones WHERE id=m.id)
 AND NOT EXISTS(SELECT 1 FROM thread_tombstones WHERE id=m.id)`;

export class WebTopics {
	constructor(private sql: SqlStorage) {
		sql.exec(
			"CREATE TABLE IF NOT EXISTS web_topics(thread TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,ref TEXT NOT NULL UNIQUE DEFAULT (lower(hex(randomblob(16)))))",
		);
		if (
			!sql
				.exec("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='web_topic_created'")
				.toArray().length
		) {
			sql.exec("INSERT OR IGNORE INTO web_topics(thread) SELECT id FROM threads");
			sql.exec(
				"CREATE TRIGGER web_topic_created AFTER INSERT ON threads BEGIN INSERT INTO web_topics(thread) VALUES(NEW.id); END",
			);
		}
	}
	private async header(row: Header, read: Reader, cutoff: number): Promise<Topic> {
		const { ref, updated, count } = row;
		let title = row.title.trim() || row.summary.trim().split("\n")[0];
		if (!title) {
			const latest = this.sql
				.exec<Index>(
					`${messages} AND m.role='user' ORDER BY m.at DESC,m.id DESC LIMIT 1`,
					row.id,
					cutoff,
				)
				.toArray()[0];
			if (latest) title = (await read(latest))?.text.trim();
		}
		return {
			ref,
			updated,
			count,
			title: Array.from(title || "タイトル未設定の話題")
				.slice(0, 70)
				.join(""),
		};
	}
	private related(thread: string, offset: number) {
		return this.sql
			.exec<TopicPage["jobs"][number]>(
				`SELECT w.ref,j.goal,d.locator AS document,s.title AS space,sw.ref AS spaceRef
 FROM research_jobs j JOIN web_refs w ON w.source=j.id
 JOIN space_job_links d ON d.job=j.id
 LEFT JOIN spaces s ON s.id=d.space LEFT JOIN web_refs sw ON sw.source=s.id
 WHERE j.thread=? ORDER BY coalesce(j.checked,j.due) DESC,j.id LIMIT ? OFFSET ?`,
				thread,
				size,
				offset,
			)
			.toArray();
	}
	async page(q: TopicQuery, now: number, read: Reader): Promise<TopicPage | undefined> {
		const cutoff = now - rawLifetime;
		const offset = (q.page - 1) * size;
		if (!q.topic) {
			const rows = this.sql
				.exec<Header>(
					`${topics} ORDER BY t.last_message_at DESC,t.id LIMIT ? OFFSET ?`,
					now - threadLifetime,
					size + 1,
					offset,
				)
				.toArray();
			const items = await Promise.all(
				rows.slice(0, size).map((row) => this.header(row, read, cutoff)),
			);
			return { items, messages: [], jobs: [], more: rows.length > size };
		}
		const row = this.sql
			.exec<Header>(`${topics} AND w.ref=?`, now - threadLifetime, q.topic)
			.toArray()[0];
		if (!row) return;
		const selected = { ...(await this.header(row, read, cutoff)), summary: row.summary };
		const jobs = this.related(row.id, q.related ? offset : 0);
		if (q.related)
			return { items: [], selected, jobs, messages: [], more: selected.count > offset + size };
		const rows = this.sql
			.exec<Index>(
				`${messages} ORDER BY m.at DESC,m.id DESC LIMIT ? OFFSET ?`,
				row.id,
				cutoff,
				21,
				(q.page - 1) * 20,
			)
			.toArray();
		const turns = await Promise.all(rows.slice(0, 20).reverse().map(read));
		const sources = pageSources(
			this.sql,
			row.id,
			turns.flatMap((m) => (m?.role === "assistant" ? [m.id] : [])),
		);
		return {
			items: [],
			selected,
			jobs,
			messages: turns.flatMap((m) => {
				if (!m) return [];
				const labels = sources.get(m.id);
				return [
					{ role: m.role, text: m.text, at: m.occurredAt, ...(labels ? { sources: labels } : {}) },
				];
			}),
			more: rows.length > 20,
		};
	}
}
