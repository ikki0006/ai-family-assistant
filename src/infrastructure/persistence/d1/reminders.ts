import type { ReminderRepository } from "../../../application/ports/reminder-repository";
import { nextVisible } from "../../../domain/reminders/period";
import type { Reminder } from "../../../domain/reminders/recurrence";
import { rules } from "./memory-rules";
export function createReminderRepository(
	db: D1Database,
): ReminderRepository & { active(group: string): Promise<Reminder[]> } {
	return {
		async active(group) {
			return (
				await db
					.prepare(
						"SELECT * FROM reminders WHERE group_id=? AND status='active' ORDER BY next_at,id",
					)
					.bind(group)
					.all<Reminder>()
			).results;
		},
		async list(group, recurringOnly = false) {
			const periods = await rules(db, group, "pause");
			return (
				await db
					.prepare(
						recurringOnly
							? "SELECT * FROM reminders WHERE group_id=? AND kind!='once' AND status IN ('active','paused') ORDER BY next_at LIMIT 100"
							: "SELECT * FROM reminders WHERE group_id=? AND status!='deleted' ORDER BY status='done',CASE WHEN status='done' THEN -next_at ELSE next_at END,id LIMIT 100",
					)
					.bind(group)
					.all<Reminder>()
			).results.map((r) => nextVisible(r, periods));
		},
		async get(group, id) {
			return db
				.prepare("SELECT * FROM reminders WHERE group_id=? AND id=?")
				.bind(group, id)
				.first<Reminder>();
		},
		async create(group, event, title, schedule) {
			await db
				.prepare(
					"INSERT OR IGNORE INTO reminders (id,group_id,title,kind,anchor_at,next_at,status,version,last_event,interval,day,month,event_at) VALUES (?,?,?,?,?,?,'active',1,?,?,?,?,?)",
				)
				.bind(
					event,
					group,
					title,
					schedule.kind,
					schedule.at,
					schedule.at,
					event,
					schedule.interval ?? 1,
					schedule.day ?? null,
					schedule.month ?? null,
					schedule.eventAt ?? null,
				)
				.run();
			const result = await this.get(group, event);
			if (!result) throw new Error("Reminder creation failed");
			return result;
		},
		async change(group, event, previous, next) {
			const result = await db
				.prepare(
					"UPDATE reminders SET title=?,kind=?,interval=?,day=?,month=?,event_at=?,anchor_at=?,next_at=?,status=?,version=version+1,last_event=? WHERE group_id=? AND id=? AND version=?",
				)
				.bind(
					next.title,
					next.kind,
					next.interval ?? 1,
					next.day ?? null,
					next.month ?? null,
					next.event_at ?? null,
					next.anchor_at,
					next.next_at,
					next.status,
					event,
					group,
					previous.id,
					previous.version,
				)
				.run();
			return result.meta.changes === 1;
		},
		async due(group, now) {
			return (
				await db
					.prepare(
						"SELECT * FROM reminders WHERE group_id=? AND status='active' AND next_at<=? ORDER BY next_at LIMIT 50",
					)
					.bind(group, now)
					.all<Reminder>()
			).results;
		},
		async wasSent(key) {
			return !!(await db
				.prepare("SELECT delivery_key FROM line_reminder_deliveries WHERE delivery_key=?")
				.bind(key)
				.first());
		},
		async finish(reminder, key, now, next) {
			await db.batch([
				db.prepare("INSERT OR IGNORE INTO line_reminder_deliveries VALUES (?,?)").bind(key, now),
				db
					.prepare(
						"UPDATE reminders SET next_at=?,status=?,version=version+1 WHERE id=? AND group_id=? AND version=?",
					)
					.bind(
						next ?? reminder.next_at,
						next === null ? "done" : "active",
						reminder.id,
						reminder.group_id,
						reminder.version,
					),
				db
					.prepare("DELETE FROM line_reminder_deliveries WHERE sent_at<?")
					.bind(now - 30 * 86400000),
			]);
		},
	};
}

// Include deleted and paused rows. The family may have registered and then withdrawn the reminder elsewhere.
export async function reminderConflict(db: D1Database, group: string, event: string, at: number) {
	return !!(await db
		.prepare(
			"SELECT 1 FROM reminders WHERE group_id=? AND (id=? OR anchor_at=? OR next_at=?) LIMIT 1",
		)
		.bind(group, event, at, at)
		.first());
}
