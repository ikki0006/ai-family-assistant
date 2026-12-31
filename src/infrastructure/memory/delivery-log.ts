import type { Decision, DeliveryLog, TopicDelivery } from "../../application/ports/briefings";
import {
	type BriefingStats,
	type Preferences,
	type Reaction,
	type Slot,
	type WeatherTrace,
	canSuggest,
} from "../../domain/proactive/schedule";

const suggestionInterval = 30 * 60000;

export class FamilyDeliveries implements DeliveryLog {
	constructor(private readonly sql: SqlStorage) {
		sql.exec(
			"CREATE TABLE IF NOT EXISTS family_deliveries(slot TEXT PRIMARY KEY,day TEXT NOT NULL,kind TEXT NOT NULL,at INTEGER NOT NULL,status TEXT NOT NULL,candidate TEXT,reaction TEXT,reacted INTEGER,decision TEXT)",
		);
		sql.exec(
			"CREATE TABLE IF NOT EXISTS delivery_preparations(slot TEXT PRIMARY KEY REFERENCES family_deliveries(slot) ON DELETE CASCADE, matched INTEGER NOT NULL)",
		);
		sql.exec(
			"CREATE TABLE IF NOT EXISTS delivery_topics(slot TEXT PRIMARY KEY REFERENCES family_deliveries(slot) ON DELETE CASCADE, thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE)",
		);
		sql.exec(
			"CREATE TABLE IF NOT EXISTS delivery_occurrences(slot TEXT PRIMARY KEY REFERENCES family_deliveries(slot) ON DELETE CASCADE, occurrence TEXT NOT NULL)",
		);
		if (
			!sql
				.exec<{ name: string }>("PRAGMA table_info(delivery_occurrences)")
				.toArray()
				.some((r) => r.name === "moment")
		)
			sql.exec("ALTER TABLE delivery_occurrences ADD COLUMN moment TEXT");
		sql.exec(
			"CREATE TABLE IF NOT EXISTS delivery_goal_reports(slot TEXT PRIMARY KEY REFERENCES family_deliveries(slot) ON DELETE CASCADE)",
		);
		sql.exec(
			"CREATE TABLE IF NOT EXISTS delivery_weather(slot TEXT PRIMARY KEY REFERENCES family_deliveries(slot) ON DELETE CASCADE, revision INTEGER,reason TEXT NOT NULL)",
		);
	}
	traceWeather(slot: Slot, trace: WeatherTrace) {
		try {
			this.sql.exec(
				"INSERT OR IGNORE INTO delivery_weather VALUES(?,?,?)",
				slot.key,
				trace.revision,
				trace.reason,
			);
		} catch {
			/* Delivery is authoritative. */
		}
	}
	weatherTrace(now: number, morning = false) {
		return (
			this.sql
				.exec<WeatherTrace & { at: number; status: string }>(
					"SELECT at,status,revision,reason FROM delivery_weather JOIN family_deliveries USING(slot) WHERE at>=? AND (?=0 OR kind='morning') ORDER BY at DESC LIMIT 1",
					now - 30 * 86400000,
					Number(morning),
				)
				.toArray()[0] ?? null
		);
	}
	hadMorning(day: string) {
		return (
			this.sql
				.exec(
					"SELECT 1 FROM family_deliveries WHERE slot=? AND status!='skipped'",
					`${day}/morning`,
				)
				.toArray().length > 0
		);
	}
	markGoalReport(slot: Slot) {
		this.sql.exec("INSERT OR IGNORE INTO delivery_goal_reports VALUES(?)", slot.key);
	}
	reportedGoal(day: string) {
		return (
			this.sql
				.exec("SELECT 1 FROM delivery_goal_reports WHERE slot=?", `${day.slice(0, 7)}-15/morning`)
				.toArray().length > 0
		);
	}
	allowed(subject: TopicDelivery | undefined, now: number) {
		if (
			subject?.thread &&
			!this.topicAllowed(subject.thread, now, subject.changed || subject.newAction)
		)
			return false;
		if (!subject?.occurrence) return true;
		const row = this.sql
			.exec<{ reaction: Reaction | null; reacted: number | null; moment: string | null }>(
				"SELECT reaction,reacted,moment FROM delivery_occurrences JOIN family_deliveries USING(slot) WHERE occurrence=? ORDER BY at DESC LIMIT 1",
				subject.occurrence,
			)
			.toArray()[0];
		if (!row) return true;
		if (row.reaction === "later") return row.reacted !== null && now - row.reacted >= 3600000;
		return (
			row.reaction !== "dismiss" &&
			(subject.newAction === true ||
				(row.moment && subject.moment ? row.moment !== subject.moment : !!subject.changed))
		);
	}
	topicAllowed(thread: string, now: number, changed = false) {
		return !this.sql
			.exec(
				`SELECT 1 FROM delivery_topics JOIN family_deliveries USING(slot)
 WHERE thread=? AND (at>? OR reaction='dismiss' AND at>? OR reaction='later' AND reacted>?)
 AND (reaction IS NOT 'later' OR reacted>?) LIMIT 1`,
				thread,
				now - (changed ? suggestionInterval : 86400000),
				now - 30 * 86400000,
				now - 3600000,
				now - 3600000,
			)
			.toArray().length;
	}
	prune(now: number) {
		this.sql.exec("DELETE FROM family_deliveries WHERE at<?", now - 30 * 86400000);
	}
	claimExtra(slot: Slot, now: number) {
		this.skip(slot, now, "stale");
		return () => {
			this.sql.exec(
				"DELETE FROM family_deliveries WHERE slot=? AND status='skipped' AND at=?",
				slot.key,
				now,
			);
		};
	}
	available(slot: Slot, p: Preferences, now: number) {
		if (this.sql.exec("SELECT 1 FROM family_deliveries WHERE slot=?", slot.key).toArray().length)
			return false;
		if (slot.kind !== "extra") return true;
		return canSuggest(p, now) && this.remaining(slot.day, p.limit, now);
	}
	// Scheduled agendas can still go out. Only a recent suggestion suppresses their optional prompt.
	recentSuggestion(now: number) {
		return (
			this.sql
				.exec(
					"SELECT 1 FROM family_deliveries WHERE at>? AND status!='skipped' AND (kind='extra' OR candidate IS NOT NULL) LIMIT 1",
					now - suggestionInterval,
				)
				.toArray().length > 0
		);
	}
	private remaining(day: string, limit: number, now: number) {
		const row = this.sql
			.exec<{ used: number; last: number | null }>(
				"SELECT COUNT(*) FILTER (WHERE day=? AND kind='extra') AS used,MAX(at) AS last FROM family_deliveries WHERE status!='skipped'",
				day,
			)
			.one();
		return row.used < limit && (row.last === null || now - row.last >= suggestionInterval);
	}
	eligible(key: string, now: number) {
		return this.disposition(key, now) !== "blocked";
	}
	disposition(key: string, now: number) {
		const row = this.sql
			.exec<{ reaction: Reaction | null; reacted: number | null }>(
				"SELECT reaction,reacted FROM family_deliveries WHERE candidate=? ORDER BY at DESC LIMIT 1",
				key,
			)
			.toArray()[0];
		if (!row) return "new";
		return row.reaction === "later" && row.reacted !== null && now - row.reacted >= 3600000
			? "later"
			: "blocked";
	}
	react(slot: string, reaction: Reaction, now: number) {
		return (
			this.sql
				.exec(
					"UPDATE family_deliveries SET reaction=?,reacted=? WHERE slot=? AND status='sent' AND candidate IS NOT NULL AND reaction IS NULL AND at>? RETURNING slot",
					reaction,
					now,
					slot,
					now - 86400000,
				)
				.toArray().length === 1
		);
	}
	stats(now: number) {
		return this.sql
			.exec<
				Omit<
					BriefingStats,
					| "turns"
					| "morningFetch"
					| "weatherFetch"
					| "weatherTrace"
					| "morningTrace"
					| "checks"
					| "areas"
					| "review"
					| "comparison"
					| "analysis"
					| "secretary"
				>
			>(
				`WITH outcomes AS (
 SELECT d.*,matched,w.reason AS weatherReason,(status='skipped' OR (status='sent' AND kind!='extra' AND candidate IS NULL)) AS omitted
 FROM family_deliveries d LEFT JOIN delivery_preparations USING(slot) LEFT JOIN delivery_weather w USING(slot) WHERE at BETWEEN ? AND ?
 )
 SELECT count(*) total,
 count(*) FILTER(WHERE status='sent' AND kind!='extra' AND candidate IS NULL) AS plain,
 count(*) FILTER(WHERE status='sent' AND kind!='extra' AND candidate IS NOT NULL) AS bundled,
 count(*) FILTER(WHERE status IN ('refused','rejected')) AS rejected,
 count(*) FILTER(WHERE status='denied') AS denied,
 count(DISTINCT date(at/1000,'unixepoch','+9 hours')) FILTER(WHERE status='refused') AS rejectionDays,
 count(*) FILTER(WHERE status='refused' AND weatherReason='selected') AS weatherRejected,
 count(*) FILTER(WHERE status='refused' AND (weatherReason!='selected' OR (weatherReason IS NULL AND kind='evening'))) AS otherRejected,
 count(*) FILTER(WHERE omitted AND decision='disabled') AS disabled,
 count(*) FILTER(WHERE omitted AND (decision IS NULL OR decision NOT IN ('disabled','empty','calendarMissing','filtered','suppressed','unavailable','stale','declined','failed'))) AS unknownReason,
 count(*) FILTER(WHERE status='sent' AND kind!='extra') AS scheduled,
 count(*) FILTER(WHERE status='sent' AND kind='extra') AS extra,
 count(*) FILTER(WHERE status='sent' AND candidate IS NOT NULL) AS proposals,
 count(*) FILTER(WHERE reaction='helpful') AS helpful,
 count(*) FILTER(WHERE reaction='later') AS later,
 count(*) FILTER(WHERE reaction='dismiss') AS dismiss,
 count(*) FILTER(WHERE status='skipped') AS skipped,
 count(*) FILTER(WHERE omitted AND decision='empty') AS empty,
 count(*) FILTER(WHERE omitted AND decision='calendarMissing') AS calendarMissing,
 count(*) FILTER(WHERE omitted AND decision='filtered') AS filtered,
 count(*) FILTER(WHERE omitted AND decision='suppressed') AS suppressed,
 count(*) FILTER(WHERE omitted AND decision='unavailable') AS unavailable,
 count(*) FILTER(WHERE omitted AND decision='stale') AS stale,
 count(*) FILTER(WHERE matched=1) AS matched,
 count(*) FILTER(WHERE matched=0) AS unmatched,
 count(*) FILTER(WHERE omitted AND decision='declined') AS declined,
 count(*) FILTER(WHERE omitted AND decision='failed') AS failed,
 count(*) FILTER(WHERE status='reserved') AS uncertain
 FROM outcomes`,
				now - 30 * 86400000,
				now,
			)
			.one();
	}
	reserve(
		slot: Slot,
		now: number,
		candidate?: string,
		decision?: Decision,
		subject?: TopicDelivery,
		linked?: boolean,
	) {
		if (candidate && !this.eligible(candidate, now)) return false;
		if (!this.allowed(subject, now)) return false;
		const reserved =
			this.sql
				.exec(
					"INSERT OR IGNORE INTO family_deliveries VALUES(?,?,?,?,'reserved',?,NULL,NULL,?) RETURNING slot",
					slot.key,
					slot.day,
					slot.kind,
					now,
					candidate ?? null,
					decision ?? null,
				)
				.toArray().length === 1;
		if (reserved) this.recordLink(slot, linked);
		if (reserved && subject?.thread)
			this.sql.exec(
				"INSERT INTO delivery_topics(slot,thread) VALUES(?,?)",
				slot.key,
				subject.thread,
			);
		if (reserved && subject?.occurrence) {
			this.sql.exec(
				"INSERT INTO delivery_occurrences VALUES(?,?,?)",
				slot.key,
				subject.occurrence,
				subject.moment ?? null,
			);
			if (subject.thread && subject.moment)
				this.sql.exec(
					"UPDATE action_occurrences SET moment=?,changes=changes+(moment<>?) WHERE thread=? AND occurrence=?",
					subject.moment,
					subject.moment,
					subject.thread,
					subject.occurrence,
				);
		}
		return reserved;
	}
	// Historical 'rejected' did not distinguish access failures. Keep it visible but out of escalation.
	rejected(slot: Slot, denied = false) {
		this.sql.exec(
			"UPDATE family_deliveries SET status=? WHERE slot=? AND status='reserved'",
			denied ? "denied" : "refused",
			slot.key,
		);
	}
	sent(slot: Slot) {
		this.sql.exec("UPDATE family_deliveries SET status='sent' WHERE slot=?", slot.key);
	}
	private recordLink(slot: Slot, linked?: boolean) {
		if (linked !== undefined)
			this.sql.exec(
				"INSERT INTO delivery_preparations(slot,matched) VALUES(?,?)",
				slot.key,
				Number(linked),
			);
	}
	skip(slot: Slot, now: number, decision?: Decision, linked?: boolean) {
		const result = this.sql.exec(
			"INSERT OR IGNORE INTO family_deliveries VALUES(?,?,?,?,'skipped',NULL,NULL,NULL,?)",
			slot.key,
			slot.day,
			slot.kind,
			now,
			decision ?? null,
		);
		if (result.rowsWritten) this.recordLink(slot, linked);
	}
}
