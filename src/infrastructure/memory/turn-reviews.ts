import type { Route } from "../../application/decisions/route-conversation";
import type { Expectation } from "../../application/memory/review-requests";

import { diagnostics } from "../observability/diagnostics";

// Silence and a plain reply are reviewable. A pending operation or uncertain delivery never is.
const missed = `expected='once' AND effect='none' AND address IN ('direct','continuation') AND
 ((route='observe' AND delivery='none') OR (route='respond' AND delivery='accepted'))`;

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
		review: boolean,
	) {
		this.write(
			`INSERT OR IGNORE INTO turn_reviews(source,route,address,effect,expected)
SELECT id,?,?,?,? FROM family_messages WHERE id=? AND role='user' AND id NOT LIKE 'postback:%'`,
			route,
			address,
			route === "observe" ? "none" : "pending",
			review ? "pending" : "other",
			source,
		);
	}
	classify(items: Expectation[]) {
		for (const { source, expected } of items) {
			this.write(
				"UPDATE turn_reviews SET expected=? WHERE source=? AND expected='pending'",
				expected,
				source,
			);
		}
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
