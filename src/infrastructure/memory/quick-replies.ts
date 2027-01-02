import type { ReplyChoice } from "../../application/ports/quick-reply";
import type { QuickReply } from "../../application/ports/quick-reply";
export class QuickReplies {
	constructor(private readonly sql: SqlStorage) {
		sql.exec(
			"CREATE TABLE IF NOT EXISTS quick_replies (id TEXT PRIMARY KEY,batch TEXT NOT NULL,owner TEXT,payload TEXT NOT NULL,expires INTEGER NOT NULL)",
		);
	}
	issue(
		items: { label: string; choice: ReplyChoice }[],
		owner: string | null,
		now: number,
		ttl = 15 * 60000,
	): QuickReply[] {
		this.prune(now);
		// Bound storage if questions go unanswered.
		this.sql.exec(
			"DELETE FROM quick_replies WHERE batch IN (SELECT batch FROM quick_replies GROUP BY batch ORDER BY MIN(expires) DESC LIMIT -1 OFFSET 50)",
		);
		const batch = crypto.randomUUID();
		return items.map(({ label, choice }) => {
			const id = crypto.randomUUID();
			this.sql.exec(
				"INSERT INTO quick_replies VALUES(?,?,?,?,?)",
				id,
				batch,
				owner,
				JSON.stringify(choice),
				now + ttl,
			);
			return { label, data: `qr:${id}`, displayText: label };
		});
	}
	// Store the visible label with its source, never the opaque token in conversation history.
	link(buttons: QuickReply[] | undefined, origin: string) {
		for (const button of buttons ?? [])
			this.sql.exec(
				"UPDATE quick_replies SET payload=json_set(payload,'$.origin',?,'$.label',?) WHERE id=?",
				origin,
				button.label,
				button.data.slice(3),
			);
	}
	// Only the original family button on the quoted or immediately preceding LINE delivery.
	declinable(origin: string | undefined, now: number) {
		if (!origin) return;
		const rows = this.sql
			.exec<{ thread: string; id: string }>(
				`SELECT m.thread,q.id FROM quick_replies q JOIN thread_members m ON m.message_id=json_extract(q.payload,'$.origin')
 JOIN family_deliveries d ON d.slot=json_extract(q.payload,'$.slot')
 WHERE (m.line_id=? OR m.message_id=?) AND q.expires>? AND q.owner='family'
 AND json_extract(q.payload,'$.kind')='briefing' AND json_extract(q.payload,'$.reaction')='dismiss'
 AND d.status='sent' AND d.candidate IS NOT NULL AND d.reaction IS NULL LIMIT 2`,
				origin,
				origin,
				now,
			)
			.toArray();
		if (rows.length === 1 && rows[0]) return { thread: rows[0].thread, button: `qr:${rows[0].id}` };
	}
	consume(
		data: string,
		speaker: string | undefined,
		now: number,
	): (ReplyChoice & { origin?: string; label?: string }) | null {
		if (!/^qr:[a-f0-9-]{36}$/.test(data)) return null;
		const row = this.sql
			.exec<{ batch: string; owner: string | null; payload: string }>(
				"SELECT * FROM quick_replies WHERE id=? AND expires>?",
				data.slice(3),
				now,
			)
			.toArray()[0];
		if (!row) return null;
		const choice = JSON.parse(row.payload) as ReplyChoice;
		// Owner groups outstanding buttons for cleanup. Only the assignee may mark their task done.
		if (!mayConsume(choice, row.owner, speaker)) return null;
		this.sql.exec("DELETE FROM quick_replies WHERE batch=?", row.batch);
		return choice;
	}
	clearConversation(owner: string) {
		this.sql.exec(
			"DELETE FROM quick_replies WHERE owner=? AND json_extract(payload, '$.kind') = 'conversation'",
			owner,
		);
	}
	prune(now: number) {
		this.sql.exec("DELETE FROM quick_replies WHERE expires<=?", now);
	}
	clearDetached() {
		this.sql.exec(`DELETE FROM quick_replies WHERE json_extract(payload,'$.origin') IS NOT NULL AND NOT EXISTS (
 SELECT 1 FROM thread_members t WHERE t.message_id=json_extract(payload,'$.origin'))`);
	}
	clear() {
		this.sql.exec("DELETE FROM quick_replies");
	}
}

function mayConsume(choice: ReplyChoice, owner: string | null, speaker: string | undefined) {
	const own = !!speaker && speaker !== "unknown" && owner === speaker;
	if (choice.kind === "finance") return own;
	if (choice.kind === "change") return mayConfirmChange(choice.change, owner, speaker);
	if (choice.kind === "erase" && choice.personal && owner !== speaker) return false;
	if (choice.kind === "task_complete" && choice.owner !== speaker) return false;
	if (owner && (!speaker || speaker === "unknown")) return false;
	return true;
}

function personalTask(command: import("../../application/ports/schedule-command").ScheduleCommand) {
	return (
		command.type === "complete_task" ||
		(command.type === "create_task" && command.names.includes("自分"))
	);
}

function mayConfirmChange(
	change: import("../../application/ports/quick-reply").ConfirmedChange,
	owner: string | null,
	speaker: string | undefined,
) {
	if (!speaker || speaker === "unknown") return false;
	if (change.type === "preferences" || change.type === "rule" || change.type === "memory")
		return speaker === owner;
	if (change.type === "calendar") return speaker === owner && speaker === change.actor;
	return change.type !== "schedule" || speaker === owner || !personalTask(change.command);
}
