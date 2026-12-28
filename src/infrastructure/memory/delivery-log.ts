import type { Decision, DeliveryLog } from "../../application/ports/briefings";
import {
	type BriefingStats,
	type Preferences,
	type Reaction,
	type Slot,
	canSuggest,
} from "../../domain/proactive/schedule";

export class FamilyDeliveries implements DeliveryLog {
	constructor(private readonly sql: SqlStorage) {
		sql.exec(
			"CREATE TABLE IF NOT EXISTS family_deliveries(slot TEXT PRIMARY KEY,day TEXT NOT NULL,kind TEXT NOT NULL,at INTEGER NOT NULL,status TEXT NOT NULL,candidate TEXT,reaction TEXT,reacted INTEGER,decision TEXT)",
		);
	}
	prune(now: number) {
		this.sql.exec("DELETE FROM family_deliveries WHERE at<?", now - 30 * 86400000);
	}
	available(slot: Slot, p: Preferences, now: number) {
		if (this.sql.exec("SELECT 1 FROM family_deliveries WHERE slot=?", slot.key).toArray().length)
			return false;
		if (slot.kind !== "extra") return true;
		return canSuggest(p, now) && this.remaining(slot.day, p.limit, now);
	}
	private remaining(day: string, limit: number, now: number) {
		const row = this.sql
			.exec<{ used: number; last: number | null }>(
				"SELECT COUNT(*) FILTER (WHERE day=? AND kind='extra') AS used,MAX(at) AS last FROM family_deliveries WHERE status!='skipped'",
				day,
			)
			.one();
		return row.used < limit && (row.last === null || now - row.last >= 30 * 60000);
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
			.exec<Omit<BriefingStats, "review" | "comparison">>(
				`SELECT
 count(*) FILTER(WHERE status='sent' AND kind!='extra') AS scheduled,
 count(*) FILTER(WHERE status='sent' AND kind='extra') AS extra,
 count(*) FILTER(WHERE status='sent' AND candidate IS NOT NULL) AS proposals,
 count(*) FILTER(WHERE reaction='helpful') AS helpful,
 count(*) FILTER(WHERE reaction='later') AS later,
 count(*) FILTER(WHERE reaction='dismiss') AS dismiss,
 count(*) FILTER(WHERE status='skipped' AND decision NOT IN ('declined','failed')) AS skipped,
 count(*) FILTER(WHERE decision='declined') AS declined,
 count(*) FILTER(WHERE decision='failed') AS failed,
 count(*) FILTER(WHERE status='reserved') AS uncertain
 FROM family_deliveries WHERE at>=?`,
				now - 30 * 86400000,
			)
			.one();
	}
	reserve(slot: Slot, now: number, candidate?: string, decision?: Decision) {
		if (candidate && !this.eligible(candidate, now)) return false;
		return (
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
				.toArray().length === 1
		);
	}
	sent(slot: Slot) {
		this.sql.exec("UPDATE family_deliveries SET status='sent' WHERE slot=?", slot.key);
	}
	skip(slot: Slot, now: number, decision?: Decision) {
		this.sql.exec(
			"INSERT OR IGNORE INTO family_deliveries VALUES(?,?,?,?,'skipped',NULL,NULL,NULL,?)",
			slot.key,
			slot.day,
			slot.kind,
			now,
			decision ?? null,
		);
	}
}
