import { rawLifetime } from "../../domain/threads/thread";
import type { ConversationLog } from "../observability/diagnostics";

// Pointers to messages, never model output, permissions, or a copy of a balance.
// All pointers expire with the family's existing message lifecycle.
export function installReplyContext(sql: SqlStorage) {
	sql.exec(`CREATE TABLE IF NOT EXISTS reply_context(
 reply TEXT PRIMARY KEY REFERENCES thread_members(message_id) ON DELETE CASCADE,
 source TEXT NOT NULL REFERENCES turn_reviews(source) ON DELETE CASCADE,
 goal TEXT NOT NULL REFERENCES thread_members(message_id) ON DELETE CASCADE,
 basis TEXT REFERENCES thread_members(message_id) ON DELETE SET NULL,
 purpose TEXT NOT NULL, gap TEXT)`);
}

type Trace = ConversationLog["trace"];
export type ResumePoint = {
	reply: string;
	source: string;
	goal: string;
	basis: string | null;
	purpose: string;
	gap: string | null;
	month: string | null;
	kind: string | null;
};
export function savePoint(
	sql: SqlStorage,
	reply: string,
	source: string,
	trace: Trace,
	prior?: ResumePoint,
) {
	const obtained = !!sql.exec("SELECT 1 FROM reply_targets WHERE reply=? LIMIT 1", reply).toArray()
		.length;
	const issue = gap(trace);
	// Checked information can be part of a delivered answer without a
	// reusable tool target. Keep the reply itself, never invent a resource ID.
	const included = Object.values(trace.reads).some((stages) => stages?.includes("included"));
	if (!prior && !obtained && !included && !issue && trace.stop !== "clarify") return;
	const basis = obtained ? reply : (prior?.basis ?? (included ? reply : null));
	const goal = prior?.goal ?? source;
	// Preserve the question behind an interrupted investigation, not the error message.
	// A request to disambiguate is only about this question, never the goal of later turns.
	const purpose =
		prior &&
		prior.purpose !== "target" &&
		["read", "respond", "previous_result", "consult"].includes(trace.purpose)
			? prior.purpose
			: trace.purpose;
	sql.exec(
		`INSERT OR IGNORE INTO reply_context(reply,source,goal,basis,purpose,gap)
 SELECT a.id,r.source,g.message_id,?,?,? FROM turn_reviews r JOIN family_messages m ON m.id=r.source
 JOIN family_messages a ON a.id='answer:'||m.event_id AND a.role='assistant'
 JOIN thread_members t ON t.message_id=a.id
 JOIN thread_members u ON u.message_id=m.id AND u.thread=t.thread
 JOIN thread_members g ON g.message_id=? AND g.thread=t.thread
 WHERE a.id=? AND r.source=? AND r.delivery='accepted'`,
		basis,
		purpose,
		issue ?? (obtained ? null : (prior?.gap ?? null)),
		goal,
		reply,
		source,
	);
}

export function resumePoint(sql: SqlStorage, thread: string, before: number, quote?: string) {
	// Look up the newest reply first. A missing, deleted, or detached pointer
	// must never make an older answer current again.
	return sql
		.exec<ResumePoint>(
			`WITH latest AS (
 SELECT m.id,t.thread FROM thread_members t JOIN family_messages m ON m.id=t.message_id
 WHERE t.thread=?1 AND m.at<=?2 AND m.at>?3 AND m.role='assistant'
 AND (?4 IS NULL OR ?4 IN (m.id,t.line_id)) ORDER BY m.at DESC,m.rowid DESC LIMIT 1)
 SELECT c.*,x.month,p.kind FROM latest t JOIN reply_context c ON c.reply=t.id
 JOIN turn_reviews r ON r.source=c.source AND r.delivery='accepted'
 JOIN thread_members s ON s.message_id=c.source AND s.thread=t.thread
 JOIN thread_members g ON g.message_id=c.goal AND g.thread=t.thread
 JOIN family_messages m ON m.id=g.message_id AND m.at>?3 AND m.at<=?2
 LEFT JOIN thread_members b ON b.message_id=c.basis AND b.thread=t.thread
 LEFT JOIN reply_targets p ON p.reply=b.message_id AND (SELECT count(*) FROM reply_targets z WHERE z.reply=b.message_id)=1
 LEFT JOIN monthly_references x ON p.kind IN ('spending','household') AND p.source=x.source AND x.origin=p.origin
 WHERE c.basis IS NULL OR b.message_id IS NOT NULL`,
			thread,
			before,
			before - rawLifetime,
			quote ?? null,
		)
		.toArray()[0];
}

function gap(trace: Trace) {
	return trace.failure === "read" || (trace.mismatch && trace.result !== "verified")
		? "read"
		: trace.ungrounded
			? "unverified"
			: trace.miss
				? "partial"
				: null;
}
