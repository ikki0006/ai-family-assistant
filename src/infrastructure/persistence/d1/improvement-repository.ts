import type {
	Improvement,
	ImprovementRepository,
} from "../../../application/ports/improvement-repository";

export function createImprovementRepository(db: D1Database): ImprovementRepository {
	const projection = "id, group_id AS groupId, specification, version, status";
	return {
		async create(groupId, eventId, specification) {
			await db
				.prepare(
					"INSERT OR IGNORE INTO improvements (id, group_id, event_id, specification, version, status) VALUES (?, ?, ?, ?, 1, 'pending')",
				)
				.bind(crypto.randomUUID(), groupId, eventId, specification)
				.run();
			const row = await db
				.prepare(`SELECT ${projection} FROM improvements WHERE group_id = ? AND event_id = ?`)
				.bind(groupId, eventId)
				.first<Improvement>();
			if (!row) throw new Error("Improvement persistence failed");
			return row;
		},
		get(groupId, id) {
			return db
				.prepare(`SELECT ${projection} FROM improvements WHERE group_id = ? AND id = ?`)
				.bind(groupId, id)
				.first<Improvement>();
		},
		async cancel(groupId, id, version) {
			const result = await db
				.prepare(
					"DELETE FROM improvements WHERE group_id=? AND id=? AND version=? AND status='pending'",
				)
				.bind(groupId, id, version)
				.run();
			return result.meta.changes === 1;
		},
		async claim(groupId, id, version) {
			const result = await db
				.prepare(
					"UPDATE improvements SET status = 'dispatching', approved_at = unixepoch(), pr_check_at = unixepoch() WHERE group_id = ? AND id = ? AND version = ? AND status = 'pending' AND created_at >= unixepoch() - 86400",
				)
				.bind(groupId, id, version)
				.run();
			return result.meta.changes === 1;
		},
		async finish(groupId, id, status) {
			await db
				.prepare(
					"UPDATE improvements SET status = ? WHERE group_id = ? AND id = ? AND status = 'dispatching'",
				)
				.bind(status, groupId, id)
				.run();
		},
	};
}

// The setting check and reservation must be atomic even across overlapping cron ticks.
// The first 42 characters are "auto:" + deployment UUID + ":".
export async function recentAutomaticIssues(db: D1Database, group: string, release?: string) {
	const { results } = await db
		.prepare(
			"SELECT substr(event_id,43) AS issue FROM improvements WHERE group_id=? AND event_id LIKE 'auto:%' AND (created_at>unixepoch()-2592000 OR event_id LIKE ?)",
		)
		.bind(group, release ? `auto:${release}:%` : null)
		.all<{ issue: string }>();
	return new Set(results.map((r) => r.issue));
}

export async function automaticRequests(db: D1Database, group: string, release: string) {
	const { results } = await db
		.prepare(
			"SELECT substr(event_id,43) AS issue,status FROM improvements WHERE group_id=? AND substr(event_id,1,42)=?",
		)
		.bind(group, `auto:${release}:`)
		.all<{ issue: string; status: string }>();
	return new Map(results.map((r) => [r.issue, r.status]));
}

export async function reserveAutomaticImprovement(
	db: D1Database,
	group: string,
	release: string,
	issue: string,
	specification: string,
) {
	return db
		.prepare(`INSERT OR IGNORE INTO improvements
 (id,group_id,event_id,specification,version,status,approved_at,pr_check_at)
 SELECT ?,?,?,?,1,'dispatching',unixepoch(),unixepoch()
 WHERE NOT EXISTS (SELECT 1 FROM family_briefings WHERE group_id=? AND coalesce(json_type(settings,'$.autoImprove'),'true')!='true')
 AND NOT EXISTS (SELECT 1 FROM improvements WHERE group_id=? AND event_id LIKE 'auto:%'
 AND (created_at>unixepoch()-86400 OR (created_at>unixepoch()-2592000 AND substr(event_id,43)=?)))
 RETURNING id,group_id AS groupId,specification,version,status`)
		.bind(
			crypto.randomUUID(),
			group,
			`auto:${release}:${issue}`,
			specification,
			group,
			group,
			issue,
		)
		.first<Improvement>();
}

// Reserve a small batch before network I/O. Only approvals made after migration
// have a due time. A missing dispatch response can still result in a real PR.
export async function reserveImprovementChecks(db: D1Database, group: string) {
	const batch = await db
		.prepare(
			`UPDATE improvements
		 SET pr_check_at = unixepoch() + CASE WHEN approved_at > unixepoch() - 10800 THEN 240 ELSE 3540 END
		 WHERE id IN (
		    SELECT id FROM improvements WHERE group_id = ?
		    AND pr_check_at > unixepoch() - 86400 AND pr_check_at <= unixepoch()
		    AND approved_at > unixepoch() - 86400 AND status IN ('dispatching','dispatched','uncertain')
		    ORDER BY pr_check_at, id LIMIT 3
		 )
		 RETURNING id, version, unixepoch()-approved_at AS age, substr(specification,1,100) AS summary`,
		)
		.bind(group)
		.all<{ id: string; version: number; age: number; summary: string }>();
	return batch.results;
}

export async function completeImprovementNotice(
	db: D1Database,
	group: string,
	id: string,
	version: number,
) {
	await db
		.prepare(
			"UPDATE improvements SET pr_check_at = NULL WHERE group_id = ? AND id = ? AND version = ?",
		)
		.bind(group, id, version)
		.run();
}
