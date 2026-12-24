import type { Session, Sessions } from "agents/sessions";
import type {
	ConversationMessage,
	ConversationSnapshot,
	MemoryBatch,
	MemoryReference,
} from "../../application/conversation/conversation";
import type { ConversationStore } from "../../application/ports/conversation-store";
import type { HistoryEntry, HistoryFilter } from "../../application/ports/thread-repository";
import { type OpenStatus, rawLifetime } from "../../domain/threads/thread";
import { ThreadIndex } from "./thread-index";

export const RETENTION_MS = rawLifetime;
// Existing facts are never re-applied when rebuilding a migrated or invalidated summary.
const pendingMessages = `SELECT m.*, s.thread, p.id IS NOT NULL AS replay
 FROM family_messages m LEFT JOIN thread_sources s ON s.message_id=m.id
 LEFT JOIN memory_processed p ON p.id=m.id
 WHERE p.id IS NULL OR s.summarized=0`;
type IndexRow = {
	id: string;
	event_id: string;
	day: string;
	at: number;
	role: "user" | "assistant";
};
export class SessionConversationStore implements ConversationStore {
	readonly threads: ThreadIndex;
	constructor(
		private readonly sql: SqlStorage,
		private readonly sessions: Sessions,
	) {
		sql.exec(
			"CREATE TABLE IF NOT EXISTS family_meta (id INTEGER PRIMARY KEY, epoch INTEGER NOT NULL, revision INTEGER NOT NULL, reset_at INTEGER NOT NULL)",
		);
		sql.exec("INSERT OR IGNORE INTO family_meta VALUES (1,0,0,0)");
		sql.exec(
			"CREATE TABLE IF NOT EXISTS memory_processed (id TEXT PRIMARY KEY,at INTEGER NOT NULL)",
		);
		sql.exec(
			"CREATE TABLE IF NOT EXISTS memory_lease (id INTEGER PRIMARY KEY,token TEXT NOT NULL,until_at INTEGER NOT NULL,revision INTEGER NOT NULL,epoch INTEGER NOT NULL)",
		);
		sql.exec("CREATE TABLE IF NOT EXISTS memory_deletions (id TEXT PRIMARY KEY)");
		sql.exec(
			"CREATE TABLE IF NOT EXISTS family_outgoing (id TEXT PRIMARY KEY,text TEXT NOT NULL,at INTEGER NOT NULL)",
		);
		sql.exec(
			"CREATE TABLE IF NOT EXISTS family_participation (id INTEGER PRIMARY KEY,last_scan INTEGER NOT NULL,last_suggestion INTEGER NOT NULL)",
		);
		sql.exec("INSERT OR IGNORE INTO family_participation VALUES (1,0,0)");
		sql.exec(
			"CREATE TABLE IF NOT EXISTS family_messages (id TEXT PRIMARY KEY,event_id TEXT UNIQUE NOT NULL,day TEXT NOT NULL,at INTEGER NOT NULL,role TEXT NOT NULL)",
		);
		sql.exec(
			"CREATE TABLE IF NOT EXISTS thread_tombstones(id TEXT PRIMARY KEY,at INTEGER NOT NULL)",
		);
		this.threads = new ThreadIndex(sql);
		sql.exec("CREATE INDEX IF NOT EXISTS family_messages_time ON family_messages(at)");
		sql.exec(
			"CREATE TABLE IF NOT EXISTS family_tombstones (id TEXT PRIMARY KEY,at INTEGER NOT NULL)",
		);
		sql.exec(
			"CREATE TABLE IF NOT EXISTS family_summaries (day TEXT PRIMARY KEY,text TEXT NOT NULL,through_at INTEGER NOT NULL)",
		);
		sql.exec("CREATE TABLE IF NOT EXISTS family_resets (id TEXT PRIMARY KEY,at INTEGER NOT NULL)");
	}
	pendingMemoryDeletions(): string[] {
		return this.sql
			.exec<{ id: string }>("SELECT id FROM memory_deletions")
			.toArray()
			.map((r) => r.id);
	}
	finishMemoryDeletion(id: string) {
		this.sql.exec("DELETE FROM memory_deletions WHERE id=?", id);
	}
	claimMemory(now: number, force = false): string | null {
		const lease = this.sql
			.exec<{ until_at: number }>("SELECT until_at FROM memory_lease WHERE id=1")
			.toArray()[0];
		if (lease && lease.until_at > now) return null;
		const pending = this.sql
			.exec<{ first_at: number | null }>(`SELECT MIN(at) AS first_at FROM (${pendingMessages})`)
			.one().first_at;
		const last = this.sql
			.exec<{ last_at: number | null }>("SELECT MAX(at) AS last_at FROM family_messages")
			.one().last_at;
		if (
			pending === null ||
			last === null ||
			(!force && now - last < 15 * 60000 && now - pending < 3600000)
		)
			return null;
		const token = crypto.randomUUID();
		const meta = this.meta();
		this.sql.exec(
			"INSERT OR REPLACE INTO memory_lease VALUES (1,?,?,?,?)",
			token,
			now + 15 * 60000,
			meta.revision,
			meta.epoch,
		);
		return token;
	}
	releaseMemory(token: string) {
		this.sql.exec("DELETE FROM memory_lease WHERE token=?", token);
	}
	memoryLeaseValid(token: string, now: number): boolean {
		const meta = this.meta();
		return (
			this.sql
				.exec(
					"SELECT id FROM memory_lease WHERE token=? AND until_at>? AND revision=? AND epoch=?",
					token,
					now,
					meta.revision,
					meta.epoch,
				)
				.toArray().length === 1
		);
	}
	async memoryBatch(token: string, now: number): Promise<MemoryBatch | null> {
		await this.prune(now);
		if (!this.memoryLeaseValid(token, now)) return null;
		const first = this.sql
			.exec<{ thread: string | null; day: string; replay: number }>(
				`${pendingMessages} ORDER BY at,id LIMIT 1`,
			)
			.toArray()[0];
		if (!first) return null;
		const { thread, day, replay } = first;
		const rows = this.sql
			.exec<IndexRow>(
				`SELECT * FROM (${pendingMessages}) WHERE thread IS ? AND day=? AND replay=? ORDER BY at,id LIMIT 100`,
				thread,
				day,
				replay,
			)
			.toArray();
		const selected = await this.selectMemoryMessages(rows, day);
		if (!selected.length) return null;
		const previous = thread
			? this.threads.get(thread)?.summary
			: this.sql
					.exec<{ text: string }>("SELECT text FROM family_summaries WHERE day=?", day)
					.toArray()[0]?.text;
		return {
			messages: selected,
			previousSummary: previous ?? "",
			summaryOnly: Boolean(replay),
			day,
			...(thread ? { thread } : {}),
			...this.meta(),
		};
	}
	private async selectMemoryMessages(
		rows: IndexRow[],
		day: string,
	): Promise<ConversationMessage[]> {
		const selected: ConversationMessage[] = [];
		let size = 0;
		for (const row of rows) {
			if (row.day !== day) break;
			const message = await this.readMessage(row);
			if (!message) continue;
			size += new TextEncoder().encode(message.text).length + 200;
			if (size > 12000 && selected.length) break;
			selected.push(message);
		}

		return selected;
	}

	async completeMemory(
		batch: MemoryBatch,
		summary: string,
		topic?: { title: string; status: OpenStatus },
	) {
		if (batch.revision !== this.meta().revision || batch.epoch !== this.meta().epoch) return;
		if (batch.thread) {
			if (!topic) return;
			this.threads.organize(
				batch.thread,
				summary,
				topic.title,
				topic.status,
				batch.messages.at(-1)?.occurredAt ?? 0,
			);
		} else
			await this.saveSummary(
				batch.day,
				summary,
				batch.messages.at(-1)?.occurredAt ?? 0,
				batch.revision,
			);
		for (const m of batch.messages) {
			if (batch.thread)
				this.sql.exec(
					"UPDATE thread_sources SET summarized=1 WHERE message_id=? AND thread=?",
					m.id,
					batch.thread,
				);
			this.sql.exec("INSERT OR IGNORE INTO memory_processed VALUES (?,?)", m.id, m.occurredAt);
		}
	}

	recordOutgoing(id: string, text: string, now: number) {
		this.sql.exec("INSERT OR REPLACE INTO family_outgoing VALUES (?,?,?)", id, text, now);
	}
	outgoing(id: string, now: number): string | undefined {
		return this.sql
			.exec<{ text: string }>(
				"SELECT text FROM family_outgoing WHERE id=? AND at>?",
				id,
				now - RETENTION_MS,
			)
			.toArray()[0]?.text;
	}
	participation() {
		return this.sql
			.exec<{ last_scan: number; last_suggestion: number }>(
				"SELECT * FROM family_participation WHERE id=1",
			)
			.one();
	}
	markSuggestion(now: number) {
		this.sql.exec("UPDATE family_participation SET last_suggestion=? WHERE id=1", now);
	}
	meta() {
		return this.sql
			.exec<{ epoch: number; revision: number; reset_at: number }>(
				"SELECT * FROM family_meta WHERE id=1",
			)
			.one();
	}
	private session(day: string): Session {
		return this.sessions.session(day);
	}
	async append(
		message: ConversationMessage,
		eventId: string,
		now: number,
	): Promise<MemoryReference | null> {
		await this.prune(now);
		const meta = this.meta();
		if (
			message.occurredAt <= meta.reset_at ||
			message.occurredAt < now - RETENTION_MS ||
			message.occurredAt > now + 60000 ||
			this.sql
				.exec(
					"SELECT id FROM family_tombstones WHERE id=? UNION SELECT id FROM thread_tombstones WHERE id=?",
					message.id,
					message.id,
				)
				.toArray().length
		)
			return null;
		const duplicate = this.sql
			.exec<IndexRow>("SELECT * FROM family_messages WHERE event_id=? OR id=?", eventId, message.id)
			.toArray()[0];
		if (duplicate) return { messageId: duplicate.id, epoch: meta.epoch };
		if (
			message.role === "user" &&
			this.sql
				.exec("SELECT id FROM family_messages WHERE at>=? LIMIT 1", message.occurredAt)
				.toArray().length
		)
			this.invalidate();
		await this.session(message.day).appendMessage({
			id: message.id,
			role: message.role,
			parts: [{ type: "text", text: message.text }],
			createdAt: new Date(message.occurredAt),
			metadata: { speaker: message.speaker, occurredAt: message.occurredAt, day: message.day },
		});
		this.sql.exec(
			"INSERT INTO family_messages VALUES (?,?,?,?,?)",
			message.id,
			eventId,
			message.day,
			message.occurredAt,
			message.role,
		);
		// A late event can make an existing daily summary stale.
		this.sql.exec(
			"DELETE FROM family_summaries WHERE day=? AND through_at>=?",
			message.day,
			message.occurredAt,
		);
		return { messageId: message.id, epoch: meta.epoch };
	}
	private async readMessage(
		row: Omit<IndexRow, "event_id">,
	): Promise<ConversationMessage | undefined> {
		const stored = await this.session(row.day).getMessage(row.id);
		if (!stored) return;
		const metadata = stored.metadata as { speaker?: string } | undefined;
		return {
			id: row.id,
			day: row.day,
			occurredAt: row.at,
			role: row.role,
			speaker: metadata?.speaker ?? "unknown",
			text: stored.parts
				.filter((p) => p.type === "text")
				.map((p) => p.text ?? "")
				.join("\n"),
		};
	}
	async threadHistory(thread: string, before: number, limit = 24) {
		const rows = this.threads.rows(thread, before, limit);
		const messages = await Promise.all(rows.map((row) => this.readMessage(row)));
		return messages.filter((m) => m !== undefined);
	}
	async threadCandidates(before: number, text = "") {
		return Promise.all(
			this.threads.candidates(before, text).map(async ({ id, title, summary, status }) => ({
				id,
				title,
				summary,
				status,
				messages: await this.threadHistory(id, before, 3),
			})),
		);
	}
	async search(filter: HistoryFilter, before: number): Promise<HistoryEntry[]> {
		const query = filter.query.normalize("NFKC").toLowerCase();
		const rows = await this.originals(filter, before);
		return rows.map((m) => {
			const pos = m.text.normalize("NFKC").toLowerCase().indexOf(query);
			return {
				role: m.role,
				at: m.occurredAt,
				speaker: m.speaker,
				text: m.text.slice(Math.max(0, pos - 100), pos + 300),
			};
		});
	}
	async originals(filter: HistoryFilter, before: number): Promise<ConversationMessage[]> {
		const result: ConversationMessage[] = [];
		const query = filter.query.normalize("NFKC").toLowerCase();
		const start = Math.max(filter.from ?? 0, Date.now() - RETENTION_MS);
		const end = Math.min(filter.to ?? before, before);
		const thread = filter.thread ?? null;
		let cursor = end;
		let last = "";
		while (result.length < filter.limit) {
			const rows = this.sql
				.exec<IndexRow>(
					"SELECT family_messages.* FROM family_messages LEFT JOIN thread_members ON message_id=id WHERE at>=? AND (at<? OR (at=? AND id<?)) AND (? IS NULL OR thread=?) ORDER BY at DESC,id DESC LIMIT 64",
					start,
					cursor,
					cursor,
					last,
					thread,
					thread,
				)
				.toArray();
			if (!rows.length) break;
			for (const row of rows) {
				cursor = row.at;
				last = row.id;
				const entry = await this.readMessage(row);
				if (entry && matches(entry, filter, query)) result.push(entry);
				if (result.length >= filter.limit) break;
			}
		}
		return result;
	}
	async snapshot(reference: MemoryReference, now: number): Promise<ConversationSnapshot | null> {
		await this.prune(now);
		const meta = this.meta();
		const current = this.sql
			.exec<IndexRow>("SELECT * FROM family_messages WHERE id=?", reference.messageId)
			.toArray()[0];
		if (meta.epoch !== reference.epoch || !current) return null;
		const rows = this.sql
			.exec<IndexRow>(
				"SELECT * FROM family_messages WHERE at<=? AND at>(SELECT reset_at FROM family_meta WHERE id=1) ORDER BY at DESC,id DESC LIMIT ?",
				current.at,
				10,
			)
			.toArray()
			.reverse();
		const messages: ConversationMessage[] = [];
		for (const row of rows) {
			const message = await this.readMessage(row);
			if (message) messages.push(message);
		}
		// The triggering question is always last, even when timestamps tie.
		const question = messages.find((m) => m.id === current.id);
		if (!question) return null;
		return {
			revision: meta.revision,
			epoch: meta.epoch,
			summaries: [],
			messages: [...messages.filter((m) => m.id !== current.id), question],
		};
	}
	async saveSummary(
		day: string,
		text: string,
		through: number,
		revision: number,
	): Promise<boolean> {
		if (this.meta().revision !== revision) return false;
		const previous = this.sql
			.exec<{ through_at: number }>("SELECT through_at FROM family_summaries WHERE day=?", day)
			.toArray()[0];
		if (previous && previous.through_at >= through) return false;
		this.sql.exec(
			"INSERT INTO family_summaries VALUES (?,?,?) ON CONFLICT(day) DO UPDATE SET text=excluded.text,through_at=excluded.through_at",
			day,
			text,
			through,
		);
		return true;
	}
	private invalidate() {
		this.sql.exec("UPDATE family_meta SET revision=revision+1 WHERE id=1");
		this.sql.exec("DELETE FROM family_summaries");
	}
	async deleteThread(id: string, version: number, now: number) {
		await this.prune(now);
		if (this.threads.get(id)?.version !== version) return false;
		this.invalidate();
		this.sql.exec(
			"INSERT OR IGNORE INTO memory_deletions SELECT 'topic:'||message_id FROM thread_sources WHERE thread=?",
			id,
		);
		this.sql.exec(
			"INSERT OR REPLACE INTO thread_tombstones SELECT message_id,? FROM thread_sources WHERE thread=?",
			now,
			id,
		);
		this.sql.exec(
			"DELETE FROM family_outgoing WHERE id IN (SELECT line_id FROM thread_members WHERE thread=?)",
			id,
		);
		const rows = this.sql
			.exec<IndexRow>(
				"SELECT family_messages.* FROM family_messages JOIN thread_members ON message_id=id WHERE thread=?",
				id,
			)
			.toArray();
		for (const row of rows) {
			await this.session(row.day).deleteMessages([row.id]);
			this.sql.exec("DELETE FROM family_messages WHERE id=?", row.id);
		}
		this.threads.remove(id);
		return true;
	}
	async forget(messageId: string, now: number): Promise<void> {
		this.sql.exec("INSERT OR IGNORE INTO memory_deletions VALUES (?)", messageId);
		this.sql.exec("INSERT OR REPLACE INTO family_tombstones VALUES (?,?)", messageId, now);
		this.invalidate();
		this.threads.invalidateSource(messageId);
		this.sql.exec("DELETE FROM family_outgoing");
		// All assistant messages could contain information derived from the removed message.
		const rows = this.sql
			.exec<IndexRow>("SELECT * FROM family_messages WHERE id=? OR role='assistant'", messageId)
			.toArray();
		for (const row of rows) {
			await this.session(row.day).deleteMessages([row.id]);
			this.sql.exec("DELETE FROM family_messages WHERE id=?", row.id);
		}
	}
	requestProfileClear() {
		this.sql.exec("INSERT OR IGNORE INTO memory_deletions VALUES ('profiles:*')");
	}
	async reset(eventId: string, occurredAt: number, now: number): Promise<void> {
		if (this.sql.exec("SELECT id FROM family_resets WHERE id=?", eventId).toArray().length) return;
		this.sql.exec("INSERT INTO family_resets VALUES (?,?)", eventId, now);
		this.sql.exec("INSERT OR IGNORE INTO memory_deletions VALUES ('*')");
		this.sql.exec("DELETE FROM threads");
		this.sql.exec("DELETE FROM memory_processed");
		this.sql.exec("DELETE FROM memory_lease");
		this.sql.exec(
			"UPDATE family_meta SET epoch=epoch+1,revision=revision+1,reset_at=MAX(reset_at,?) WHERE id=1",
			Math.max(occurredAt, now),
		);
		for (const row of this.sql
			.exec<{ day: string }>("SELECT DISTINCT day FROM family_messages")
			.toArray())
			await this.session(row.day).clearMessages();
		this.sql.exec("DELETE FROM family_messages");
		this.sql.exec("DELETE FROM family_outgoing");
		this.sql.exec("DELETE FROM family_summaries");
	}
	async prune(now: number): Promise<void> {
		this.threads.pruneThreads(now);
		this.sql.exec("DELETE FROM memory_processed WHERE at<?", now - RETENTION_MS);
		this.sql.exec("DELETE FROM family_outgoing WHERE at<?", now - RETENTION_MS);
		const rows = this.sql
			.exec<IndexRow>(
				"SELECT * FROM family_messages WHERE at<? OR at<=(SELECT reset_at FROM family_meta WHERE id=1) OR id IN (SELECT id FROM family_tombstones UNION SELECT id FROM thread_tombstones) OR (role='assistant' AND at<=(SELECT MAX(at) FROM family_tombstones))",
				now - RETENTION_MS,
			)
			.toArray();
		if (rows.length) this.invalidate();
		for (const row of rows) {
			await this.session(row.day).deleteMessages([row.id]);
			this.sql.exec("DELETE FROM family_messages WHERE id=?", row.id);
		}
		this.sql.exec("DELETE FROM family_tombstones WHERE at<?", now - RETENTION_MS - 86400000);
		this.sql.exec("DELETE FROM thread_tombstones WHERE at<?", now - RETENTION_MS - 86400000);
		this.sql.exec("DELETE FROM family_resets WHERE at<?", now - RETENTION_MS - 86400000);
	}
}

function matches(entry: ConversationMessage, filter: HistoryFilter, query: string) {
	return (
		(!filter.speaker || entry.speaker === filter.speaker) &&
		entry.text.normalize("NFKC").toLowerCase().includes(query)
	);
}
