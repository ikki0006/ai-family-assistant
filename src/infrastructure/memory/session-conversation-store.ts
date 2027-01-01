import type { Session, Sessions } from "agents/sessions";
import { conversationBudgetBytes, priorTurns } from "../../application/conversation/conversation";
import type {
	ConversationMessage,
	ConversationSnapshot,
	MemoryBatch,
	MemoryReference,
	TurnExpectation,
} from "../../application/conversation/conversation";
import type { ConversationStore } from "../../application/ports/conversation-store";
import type { SpaceChange } from "../../application/ports/spaces";
import type { HistoryEntry, HistoryFilter } from "../../application/ports/thread-repository";
import { type OpenStatus, rawLifetime } from "../../domain/threads/thread";
import { FinanceInbox } from "./finance-inbox";
import { TurnReviews } from "./turn-reviews";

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
	readonly reviews: TurnReviews;
	readonly finance: FinanceInbox;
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
			"CREATE TABLE IF NOT EXISTS family_messages (id TEXT PRIMARY KEY,event_id TEXT UNIQUE NOT NULL,day TEXT NOT NULL,at INTEGER NOT NULL,role TEXT NOT NULL)",
		);
		sql.exec(
			"CREATE TABLE IF NOT EXISTS thread_tombstones(id TEXT PRIMARY KEY,at INTEGER NOT NULL)",
		);
		this.threads = new ThreadIndex(sql);
		this.finance = new FinanceInbox(sql);
		this.reviews = new TurnReviews(sql, this.finance);
		sql.exec("CREATE INDEX IF NOT EXISTS family_messages_time ON family_messages(at)");
		sql.exec(
			"CREATE TABLE IF NOT EXISTS family_tombstones (id TEXT PRIMARY KEY,at INTEGER NOT NULL)",
		);
		sql.exec(
			"CREATE TABLE IF NOT EXISTS family_summaries (day TEXT PRIMARY KEY,text TEXT NOT NULL,through_at INTEGER NOT NULL)",
		);
		sql.exec("CREATE TABLE IF NOT EXISTS family_resets (id TEXT PRIMARY KEY,at INTEGER NOT NULL)");
	}
	// Retain the original for summaries, excluding preference settings from learned facts.
	settingsSource(id: string) {
		this.sql.exec(
			"INSERT OR IGNORE INTO memory_processed SELECT id,at FROM family_messages WHERE id=? AND role='user'",
			id,
		);
		this.sql.exec("DELETE FROM memory_lease");
	}
	hasUserMessage(id: string) {
		return (
			this.sql.exec("SELECT 1 FROM family_messages WHERE id=? AND role='user'", id).toArray()
				.length === 1
		);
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
		const previousAction = thread ? this.threads.action(thread) : undefined;
		const previous = thread
			? this.threads.get(thread)?.summary
			: this.sql
					.exec<{ text: string }>("SELECT text FROM family_summaries WHERE day=?", day)
					.toArray()[0]?.text;
		return {
			messages: selected,
			previousSummary: previous ?? "",
			...(previousAction ? { previousAction } : {}),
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
		topic?: {
			title: string;
			status: OpenStatus;
			nextAction?: import("../../domain/threads/thread").NextAction | null | "keep";
		},
		reviews?: TurnExpectation[],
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
				topic.nextAction,
			);
		} else
			await this.saveSummary(
				batch.day,
				summary,
				batch.messages.at(-1)?.occurredAt ?? 0,
				batch.revision,
			);
		if (!batch.summaryOnly && reviews) this.reviews.classify(reviews);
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

	async appendAssistant(
		id: string,
		text: string,
		now: number,
		lineId?: string,
		thread?: string,
		questionId?: string,
		proposal = false,
	) {
		const ref = await this.append(
			{
				id,
				role: "assistant",
				speaker: "assistant",
				text,
				occurredAt: now,
				day: new Date(now + 9 * 3600000).toISOString().slice(0, 10),
			},
			id,
			now,
		);
		if (!ref) return;
		if (lineId) this.recordOutgoing(lineId, text, now);
		if (!this.threads.anchor(id))
			this.threads.link(id, thread ?? crypto.randomUUID(), lineId, questionId, proposal);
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
	webTopics(query: import("../../application/ports/library").TopicQuery, now: number) {
		return this.threads.webTopics.page(query, now, (row) => this.readMessage(row));
	}
	async missedReminders(now: number) {
		const rows = this.reviews.open(now);
		return Promise.all(rows.map(async (row) => ({ ...row, message: await this.readMessage(row) })));
	}
	async threadHistory(
		thread: string,
		before: number,
		limit?: number,
		point?: import("./reply-context").ResumePoint,
	) {
		// Read newest first. The model input includes at least 80 bytes of metadata per turn.
		const rows = this.threads
			.rows(thread, before, limit ?? Math.ceil(conversationBudgetBytes / 80))
			.reverse();
		const history: ConversationMessage[] = [];
		let bytes = 0;
		for (let i = 0; i < rows.length; i += 16) {
			const page = await Promise.all(rows.slice(i, i + 16).map((row) => this.readMessage(row)));
			for (const m of page) {
				if (!m) continue;
				history.push(m);
				bytes += 80 + new TextEncoder().encode(m.text).length;
			}
			if (bytes >= conversationBudgetBytes) break;
		}
		history.reverse();
		return point ? this.includePoint(history, point) : history;
	}
	private async includePoint(
		history: ConversationMessage[],
		point: import("./reply-context").ResumePoint,
	) {
		const missing = [...new Set([point.goal, point.basis, point.source])].filter(
			(id) => id && !history.some((m) => m.id === id),
		);
		for (const id of missing) {
			if (!id) continue;
			const row = this.sql
				.exec<Omit<IndexRow, "event_id">>(
					"SELECT id,day,at,role FROM family_messages WHERE id=?",
					id,
				)
				.toArray()[0];
			const m = row && (await this.readMessage(row));
			if (m) history.push(m);
		}
		return history.sort((a, b) => a.occurredAt - b.occurredAt);
	}
	private async goalHint(thread: string, before: number) {
		const point = this.reviews.resume(thread, before);
		if (!point) return;
		const row = this.sql
			.exec<Omit<IndexRow, "event_id">>(
				"SELECT id,day,at,role FROM family_messages WHERE id=? AND role='user'",
				point.goal,
			)
			.toArray()[0];
		const goal = row && (await this.readMessage(row));
		if (!goal) return;
		return { goal, kind: point.kind, purpose: point.purpose, month: point.month, gap: point.gap };
	}
	async threadCandidates(before: number, text = "", related: string[] = [], anchor?: string) {
		return Promise.all(
			this.threads
				.candidates(before, text, related, anchor)
				.map(async ({ id, title, summary, status, score }) => ({
					score,
					id,
					title,
					summary,
					status,
					monthly: this.reviews.hasMonthly(id, before),
					resume: await this.goalHint(id, before),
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
	async originals(
		filter: Omit<HistoryFilter, "query"> & { query: string | string[] },
		before: number,
	): Promise<ConversationMessage[]> {
		const queries = Array.isArray(filter.query)
			? filter.query
			: [filter.query.normalize("NFKC").toLowerCase()];
		const buckets = queries.map((query) => ({ query, hits: [] as ConversationMessage[] }));
		const start = Math.max(filter.from ?? 0, Date.now() - RETENTION_MS);
		const end = Math.min(filter.to ?? before, before);
		const thread = filter.thread ?? null;
		let cursor = end;
		let last = "";
		while (buckets.some((b) => b.hits.length < filter.limit)) {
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
				if (entry) collectMatches(buckets, filter, entry);
				if (buckets.every((b) => b.hits.length >= filter.limit)) break;
			}
		}
		return interleave(buckets, filter.limit);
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
				"SELECT * FROM family_messages WHERE (at<? OR (at=? AND rowid<=(SELECT rowid FROM family_messages WHERE id=?))) AND at>(SELECT reset_at FROM family_meta WHERE id=1) ORDER BY at DESC,family_messages.rowid DESC LIMIT ?",
				current.at,
				current.at,
				current.id,
				priorTurns + 1,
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
	applySpaceChange(change: SpaceChange, stamp: number, now: number) {
		const catalog = this.threads.jobs.spaces;
		const deliveries = catalog.deliveries(change);
		if (!catalog.apply(change, stamp, now)) return false;
		if (deliveries.length) this.invalidate();
		this.removeDeliveries(deliveries, now);
		return true;
	}
	private removeDeliveries(deliveries: { id: string }[], now: number) {
		for (const { id } of deliveries) {
			this.sql.exec("INSERT OR REPLACE INTO thread_tombstones VALUES(?,?)", id, now);
			this.sql.exec(
				"DELETE FROM family_outgoing WHERE id IN (SELECT line_id FROM thread_members WHERE message_id=?)",
				id,
			);
			this.threads.invalidateSource(id);
		}
	}
	private removeDerived(scope: "message" | "thread", value: string, now: number) {
		const deliveries = this.sql
			.exec<{ id: string }>(
				`SELECT 'research:'||j.id||':'||j.due AS id FROM research_jobs j
 JOIN job_documents d ON j.id=d.job WHERE EXISTS(
 SELECT 1 FROM revision_sources s JOIN document_revisions r ON r.source_job=s.job
 WHERE s.${scope}=? AND r.locator=d.locator AND r.revision<=d.revision)
 UNION SELECT p.delivery FROM watch_publications p JOIN document_revisions d ON d.source_job=p.source
 WHERE EXISTS(SELECT 1 FROM revision_sources s JOIN document_revisions r ON r.source_job=s.job
 WHERE s.${scope}=? AND r.locator=d.locator AND r.revision<=d.revision)`,
				value,
				value,
			)
			.toArray();
		this.removeDeliveries(deliveries, now);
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
		this.removeDerived("thread", id, now);
		this.threads.remove(id);
		await this.prune(now);
		return true;
	}
	async forget(messageId: string, now: number, sharedSource = false): Promise<void> {
		this.sql.exec("INSERT OR IGNORE INTO memory_deletions VALUES (?)", messageId);
		this.sql.exec("INSERT OR REPLACE INTO family_tombstones VALUES (?,?)", messageId, now);
		this.invalidate();
		// Mark derived replies before deleting their source. Keep unrelated topics intact.
		const source = this.sql
			.exec<{ thread: string; at: number | null }>(
				"SELECT thread,at FROM thread_sources LEFT JOIN family_messages ON message_id=id WHERE message_id=?",
				messageId,
			)
			.toArray()[0];
		const replies = this.sql
			.exec<{ id: string; line_id: string | null }>(
				"SELECT id,line_id FROM family_messages LEFT JOIN thread_members ON message_id=id WHERE role='assistant' AND (? OR thread IS NULL OR thread=?) AND at>=?",
				sharedSource ? 1 : 0,
				source?.thread ?? null,
				source?.at ?? 0,
			)
			.toArray();
		for (const reply of replies) {
			this.sql.exec("INSERT OR REPLACE INTO thread_tombstones VALUES(?,?)", reply.id, now);
			if (reply.line_id) this.sql.exec("DELETE FROM family_outgoing WHERE id=?", reply.line_id);
			this.threads.invalidateSource(reply.id);
		}
		this.removeDerived("message", messageId, now);
		this.threads.invalidateSource(messageId);
		this.sql.exec(
			"DELETE FROM family_outgoing WHERE id NOT IN (SELECT line_id FROM thread_members WHERE line_id IS NOT NULL)",
		);
		// Also mark the source once its scope is known. Legacy interrupted deletes still use the conservative fallback.
		this.sql.exec("INSERT OR REPLACE INTO thread_tombstones VALUES(?,?)", messageId, now);
		await this.prune(now);
	}
	requestProfileClear() {
		this.sql.exec("INSERT OR IGNORE INTO memory_deletions VALUES ('profiles:*')");
	}
	async reset(eventId: string, occurredAt: number, now: number): Promise<void> {
		if (this.sql.exec("SELECT id FROM family_resets WHERE id=?", eventId).toArray().length) return;
		this.sql.exec("INSERT INTO family_resets VALUES (?,?)", eventId, now);
		this.sql.exec("INSERT OR IGNORE INTO memory_deletions VALUES ('*')");
		this.sql.exec("DELETE FROM threads");
		this.threads.jobs.spaces.reset();
		this.finance.reset();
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
				"SELECT * FROM family_messages WHERE at<? OR at<=(SELECT reset_at FROM family_meta WHERE id=1) OR id IN (SELECT id FROM family_tombstones UNION SELECT id FROM thread_tombstones) OR (role='assistant' AND at<=(SELECT MAX(at) FROM family_tombstones WHERE id NOT IN (SELECT id FROM thread_tombstones)))",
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

type Matches = { query: string; hits: ConversationMessage[] };
function collectMatches(
	buckets: Matches[],
	filter: Pick<HistoryFilter, "speaker" | "limit">,
	entry: ConversationMessage,
) {
	if (filter.speaker && entry.speaker !== filter.speaker) return;
	const text = entry.text.normalize("NFKC").toLowerCase();
	for (const { query, hits } of buckets)
		if (hits.length < filter.limit && text.includes(query)) hits.push(entry);
}
function interleave(buckets: Matches[], limit: number) {
	// Interleave terms so a frequent match cannot crowd out more specific evidence.
	const unique = new Map<string, ConversationMessage>();
	for (let i = 0; i < limit; i++) {
		for (const { hits } of buckets) {
			const hit = hits[i];
			if (hit) unique.set(hit.id, hit);
		}
	}
	return [...unique.values()];
}
