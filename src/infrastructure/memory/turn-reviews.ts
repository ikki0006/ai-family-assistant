import type { Route } from "../../application/decisions/route-conversation";
import { diagnostics } from "../observability/diagnostics";

// One observation per source. No prompt, reply, calendar data or separate event log.
export class TurnReviews {
	constructor(private readonly sql: SqlStorage) {
		this.write(`CREATE TABLE IF NOT EXISTS turn_reviews(
source TEXT PRIMARY KEY REFERENCES family_messages(id) ON DELETE CASCADE,
route TEXT NOT NULL, address TEXT NOT NULL, effect TEXT NOT NULL,
delivery TEXT NOT NULL DEFAULT 'none', expected TEXT NOT NULL DEFAULT 'pending')`);
	}
	private write(statement: string, ...params: string[]) {
		try {
			this.sql.exec(statement, ...params);
		} catch {
			diagnostics.failure("conversation_review_failed");
		}
	}
	start(
		source: string,
		route: Route["mode"] | "unavailable",
		address: "direct" | "continuation" | "passive",
	) {
		this.write(
			`INSERT OR IGNORE INTO turn_reviews(source,route,address,effect)
SELECT id,?,?,? FROM family_messages WHERE id=? AND role='user' AND id NOT LIKE 'postback:%'`,
			route,
			address,
			route === "observe" ? "none" : "pending",
			source,
		);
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
