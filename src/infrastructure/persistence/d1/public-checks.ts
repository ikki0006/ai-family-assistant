import type {
	CheckState,
	PublicChecks,
	PublicSource,
} from "../../../application/ports/public-checks";
import type { CheckCounts } from "../../../domain/proactive/schedule";
const period = 30 * 86400000;
// Telemetry is best effort, separate from the authoritative lease and delivery.
export async function recordCheck(
	db: D1Database,
	family: string,
	source: PublicSource,
	sample: string,
	outcome: Exclude<CheckState["status"], "active"> | "reused",
	now: number,
) {
	await db
		.batch([
			db
				.prepare("INSERT OR IGNORE INTO public_check_activity VALUES(?,?,?,?,?)")
				.bind(family, source, sample, now, outcome),
			db
				.prepare("DELETE FROM public_check_activity WHERE family=? AND at<?")
				.bind(family, now - period),
		])
		.catch(() => undefined);
}
export async function weatherAtRevision(
	db: D1Database,
	group: string,
	revision: number | null | undefined,
) {
	if (revision == null) return null;
	return db
		.prepare(
			"SELECT at,outcome FROM public_check_activity WHERE family=? AND source='weather' AND sample=? AND at>=?",
		)
		.bind(group, String(revision), Date.now() - period)
		.first<{ at: number; outcome: string }>()
		.catch(() => null);
}
export async function checkCounts(db: D1Database, family: string, now: number) {
	return db
		.prepare(`SELECT count(*) FILTER(WHERE outcome='ready') ready,
 count(*) FILTER(WHERE outcome='unpublished') unpublished,
 count(*) FILTER(WHERE outcome='failed') failed,
 count(*) FILTER(WHERE outcome='stale') stale,
 count(*) FILTER(WHERE outcome='reused') reused,
 count(DISTINCT date(at/1000,'unixepoch','+9 hours')) FILTER(WHERE outcome='failed') failureDays
 FROM public_check_activity WHERE family=? AND source IN ('district','weather') AND at BETWEEN ? AND ?`)
		.bind(family, now - period, now)
		.first<CheckCounts>()
		.catch(() => null);
}
export function publicChecks(db: D1Database, family: string, source: PublicSource): PublicChecks {
	return {
		async load() {
			const row = await db
				.prepare("SELECT state FROM public_checks WHERE family=? AND source=?")
				.bind(family, source)
				.first<{ state: string }>();
			return row ? (JSON.parse(row.state) as CheckState) : null;
		},
		async replace(expected, next) {
			if (next.revision !== expected + 1) throw Error("Invalid public check revision");
			const values = [next.revision, JSON.stringify(next), family, source];
			const query =
				expected === 0
					? db
							.prepare(
								"INSERT OR IGNORE INTO public_checks(revision,state,family,source) VALUES(?,?,?,?)",
							)
							.bind(...values)
					: db
							.prepare(
								"UPDATE public_checks SET revision=?,state=? WHERE family=? AND source=? AND revision=?",
							)
							.bind(...values, expected);
			const changed = (await query.run()).meta.changes === 1;
			if (changed && next.status !== "active")
				await recordCheck(db, family, source, String(next.revision), next.status, Date.now());
			return changed;
		},
	};
}
