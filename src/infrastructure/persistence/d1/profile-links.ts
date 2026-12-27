type ProfileRow = {
	speaker: string;
	names_json: string;
	pending_json: string;
	version: number;
	confirmed_at: number;
	status: "self" | "linked" | "available";
};
type LinkCode = { code: string; expires: number; name: string; speaker: string | null };

export function profileLinks(db: D1Database, group: string) {
	const stmt = (sql: string, ...values: (string | number)[]) => db.prepare(sql).bind(...values);
	return {
		async list(owner: string) {
			const rows = await stmt(
				`SELECT p.speaker,p.names_json,p.pending_json,p.version,p.confirmed_at,
				CASE WHEN m.owner=? THEN 'self' WHEN m.id IS NULL THEN 'available' ELSE 'linked' END AS status
				FROM family_profiles p LEFT JOIN family_members m USING(group_id,speaker)
				WHERE p.group_id=? ORDER BY p.speaker LIMIT 10`,
				owner,
				group,
			).all<ProfileRow>();
			return rows.results;
		},
		code: (owner: string) =>
			stmt(
				"SELECT code,expires,name,speaker FROM family_link_codes WHERE group_id=? AND owner=? AND expires>?",
				group,
				owner,
				Date.now(),
			).first<LinkCode>(),
		async issue(owner: string, name: string, code: string) {
			const now = Date.now();
			const [, issued] = await db.batch([
				stmt("DELETE FROM family_link_codes WHERE expires<=?", now),
				stmt(
					`INSERT INTO family_link_codes(group_id,owner,name,code,expires)
					SELECT ?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM family_members WHERE group_id=? AND owner=?)
					AND NOT EXISTS (SELECT 1 FROM family_link_codes WHERE group_id=? AND code=?)
					ON CONFLICT(group_id,owner) DO UPDATE SET name=excluded.name,code=excluded.code,expires=excluded.expires,speaker=NULL`,
					group,
					owner,
					name,
					code,
					now + 600000,
					group,
					owner,
					group,
					code,
				),
			]);
			return Boolean(issued?.meta.changes);
		},
		async claim(code: string, speaker: string, message: string, sent: number) {
			const now = Date.now();
			const valid = `group_id=? AND code=? AND speaker IS NULL AND expires>? AND expires-600000<=?
				AND NOT EXISTS (SELECT 1 FROM family_members WHERE group_id=? AND speaker=?)`;
			const args = [group, code, now, sent, group, speaker];
			const [, claimed] = await db.batch([
				stmt(
					`INSERT INTO family_profiles(group_id,speaker,pending_json,source_ids_json)
					SELECT group_id,?,json_array(name),json_array(?) FROM family_link_codes
					WHERE ${valid} AND (SELECT count(*) FROM family_profiles WHERE group_id=?)<10
					ON CONFLICT(group_id,speaker) DO NOTHING`,
					speaker,
					message,
					...args,
					group,
				),
				stmt(
					`UPDATE family_link_codes SET speaker=? WHERE ${valid}
					AND EXISTS (SELECT 1 FROM family_profiles WHERE group_id=? AND speaker=?)`,
					speaker,
					...args,
					group,
					speaker,
				),
			]);
			return Boolean(claimed?.meta.changes);
		},
		async link(owner: string, row: ProfileRow, requireCode: boolean) {
			const id = crypto.randomUUID();
			// Batch rollback keeps a competing selection from confirming or changing any names.
			const [inserted] = await db.batch([
				stmt(
					`INSERT INTO family_members(id,group_id,speaker,owner)
					SELECT ?,group_id,speaker,? FROM family_profiles
					WHERE group_id=? AND speaker=? AND version=? AND names_json=? AND pending_json=? AND confirmed_at=?
					AND (?=0 OR EXISTS (SELECT 1 FROM family_link_codes WHERE group_id=? AND owner=? AND speaker=? AND expires>?))`,
					id,
					owner,
					group,
					row.speaker,
					row.version,
					row.names_json,
					row.pending_json,
					row.confirmed_at,
					Number(requireCode),
					group,
					owner,
					row.speaker,
					Date.now(),
				),
				stmt(
					`UPDATE family_profiles SET names_json=CASE WHEN names_json='[]' THEN pending_json ELSE names_json END,
					pending_json=CASE WHEN names_json='[]' THEN '[]' ELSE pending_json END,confirmed_at=?,version=version+1
					WHERE group_id=? AND speaker=? AND (confirmed_at=0 OR names_json='[]')
					AND EXISTS (SELECT 1 FROM family_members WHERE id=?)`,
					Date.now(),
					group,
					row.speaker,
					id,
				),
				stmt(
					`DELETE FROM family_link_codes WHERE group_id=? AND (owner=? OR speaker=?)
					AND EXISTS (SELECT 1 FROM family_members WHERE id=?)`,
					group,
					owner,
					row.speaker,
					id,
				),
			]);
			if (!inserted?.meta.changes) throw Error("Profile changed");
		},
	};
}
