import type {
	ConversationMode,
	ReminderExpectation,
} from "../../application/conversation/conversation";
import { archiveAfter } from "../../domain/threads/thread";
import { diagnostics } from "../observability/diagnostics";

// Silence and a plain reply are reviewable. A pending operation or uncertain delivery never is.
const missed = `expected='once' AND effect='none' AND address IN ('direct','continuation') AND
 ((route='observe' AND delivery='none') OR (route='respond' AND delivery='accepted'))`;

// One observation per source. No prompt, reply, calendar data or separate event log.
export class TurnReviews {
	constructor(private readonly sql: SqlStorage) {
		this.write(`CREATE TABLE IF NOT EXISTS turn_reviews(
source TEXT PRIMARY KEY REFERENCES family_messages(id) ON DELETE CASCADE,
proof TEXT REFERENCES family_messages(id) ON DELETE SET NULL,
route TEXT NOT NULL, address TEXT NOT NULL, effect TEXT NOT NULL,
delivery TEXT NOT NULL DEFAULT 'none', expected TEXT NOT NULL DEFAULT 'pending')`);
	}
	private write(statement: string, ...params: (string | null)[]) {
		try {
			this.sql.exec(statement, ...params);
		} catch {
			diagnostics.failure("conversation_review_failed");
		}
	}
	start(
		source: string,
		route: ConversationMode | "unavailable",
		address: "direct" | "continuation" | "passive",
		review: boolean,
		proof?: string,
	) {
		this.write(
			`INSERT OR IGNORE INTO turn_reviews(source,route,address,effect,expected,proof)
SELECT id,?,?,?,?,? FROM family_messages WHERE id=? AND role='user' AND id NOT LIKE 'postback:%'`,
			route,
			address,
			route === "observe" ? "none" : "pending",
			review ? "pending" : "other",
			proof ?? null,
			source,
		);
	}
	classify(items: ReminderExpectation[]) {
		for (const { source, expected } of items) {
			this.write(
				"UPDATE turn_reviews SET expected=? WHERE source=? AND expected='pending'",
				expected,
				source,
			);
		}
	}
	open(now: number) {
		return this.sql
			.exec<{
				id: string;
				event: string;
				at: number;
				day: string;
				role: "user";
				thread: string;
				version: number;
			}>(
				`SELECT m.id,m.event_id AS event,m.at,m.day,m.role,s.thread,t.version
 FROM turn_reviews r JOIN family_messages m ON m.id=r.source
 JOIN thread_sources s ON s.message_id=m.id JOIN threads t ON t.id=s.thread
 WHERE ${missed} AND (address!='continuation' OR proof IS NOT NULL)
 AND s.summarized=1 AND t.status IN ('active','waiting') AND m.at>? AND m.at<=?
 AND NOT EXISTS (SELECT 1 FROM family_messages f LEFT JOIN thread_sources n ON n.message_id=f.id
 WHERE f.role='user' AND f.id!=m.id AND f.at>=m.at AND (n.thread=s.thread OR n.thread IS NULL))
 AND NOT EXISTS (SELECT 1 FROM quick_replies q JOIN thread_members a ON a.message_id=json_extract(q.payload,'$.origin')
 WHERE a.thread=s.thread AND q.expires>? AND json_extract(q.payload,'$.kind') IN ('change','research','erase'))
 ORDER BY m.at DESC LIMIT 8`,
				now - archiveAfter,
				now - 15 * 60000,
				now,
			)
			.toArray();
	}
	stats() {
		return this.sql
			.exec<{ requests: number; missed: number; uncertain: number; pending: number }>(`SELECT
 count(*) FILTER (WHERE expected='once') requests,
 count(*) FILTER (WHERE expected='pending') pending,
 count(*) FILTER (WHERE ${missed}) missed,
 count(*) FILTER (WHERE expected='uncertain' OR effect='unknown' OR delivery='unknown') uncertain
 FROM turn_reviews`)
			.one();
	}
	// Direct and approved registrations use the same original LINE event key.
	registration(event: string, result: "registered" | "rejected" | "unknown") {
		this.write(
			`UPDATE turn_reviews SET effect=? WHERE source=(SELECT id FROM family_messages WHERE event_id=?) AND effect!='registered'`,
			result,
			event,
		);
	}
	sending(source: string) {
		this.write(
			"UPDATE turn_reviews SET delivery='unknown' WHERE source=? AND delivery='none'",
			source,
		);
	}
	accepted(source: string, question: boolean, plain: boolean) {
		const result = question ? "question" : plain ? "none" : "other";
		this.write(
			`UPDATE turn_reviews SET delivery='accepted',
effect=CASE WHEN effect='pending' THEN ? ELSE effect END
WHERE source=? AND delivery='unknown'`,
			result,
			source,
		);
	}
}
