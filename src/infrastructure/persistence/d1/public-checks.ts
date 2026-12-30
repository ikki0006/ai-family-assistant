import type {
	CheckState,
	PublicChecks,
	PublicSource,
} from "../../../application/ports/public-checks";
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
			return (await query.run()).meta.changes === 1;
		},
	};
}
