import type { DeliveryLog } from "../../application/ports/briefings";
import { type Preferences, type Slot, canSuggest } from "../../domain/proactive/schedule";

export class FamilyDeliveries implements DeliveryLog {
	constructor(private readonly sql: SqlStorage) {
		sql.exec(
			"CREATE TABLE IF NOT EXISTS family_deliveries(slot TEXT PRIMARY KEY,day TEXT NOT NULL,kind TEXT NOT NULL,at INTEGER NOT NULL,status TEXT NOT NULL)",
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
	reserve(slot: Slot, now: number) {
		return (
			this.sql
				.exec(
					"INSERT OR IGNORE INTO family_deliveries VALUES(?,?,?,?,'reserved') RETURNING slot",
					slot.key,
					slot.day,
					slot.kind,
					now,
				)
				.toArray().length === 1
		);
	}
	sent(slot: Slot) {
		this.sql.exec("UPDATE family_deliveries SET status='sent' WHERE slot=?", slot.key);
	}
	skip(slot: Slot, now: number) {
		this.sql.exec(
			"INSERT OR IGNORE INTO family_deliveries VALUES(?,?,?,?,'skipped')",
			slot.key,
			slot.day,
			slot.kind,
			now,
		);
	}
}
