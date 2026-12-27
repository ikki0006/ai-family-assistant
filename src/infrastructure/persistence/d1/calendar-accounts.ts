import type {
	CalendarItem,
	Connection,
	Member,
	Provider,
	Sharing,
	Source,
} from "../../../application/ports/calendar-accounts";

const memberJoin =
	"FROM family_members m JOIN family_profiles p ON m.group_id=p.group_id AND m.speaker=p.speaker";
const sourceQuery = `SELECT c.*,g.member,g.token,g.writable,m.speaker,json_extract(p.names_json,'$[0]') AS name
 ${memberJoin} JOIN google_connections g ON g.member=m.id JOIN user_calendars c ON c.connection=g.id WHERE m.group_id=?`;

export function calendarAccounts(db: D1Database, group: string) {
	const stmt = (sql: string, ...args: (string | number | null)[]) => db.prepare(sql).bind(...args);
	return {
		member: (owner: string) =>
			stmt(
				`SELECT m.id,json_extract(p.names_json,'$[0]') AS name ${memberJoin} WHERE m.group_id=? AND m.owner=?`,
				group,
				owner,
			).first<Member>(),
		async link(owner: string, speaker: string) {
			const result = await stmt(
				"INSERT INTO family_members(id,group_id,speaker,owner) SELECT ?,group_id,speaker,? FROM family_profiles WHERE group_id=? AND speaker=? AND confirmed_at>0 AND names_json!='[]'",
				crypto.randomUUID(),
				owner,
				group,
				speaker,
			).run();
			if (!result.meta.changes) throw Error("Profile not confirmed");
		},
		async start(
			owner: string,
			state: string,
			provider: Provider,
			proof: string,
			member: string | null,
		) {
			await db.batch([
				stmt("DELETE FROM calendar_grants WHERE expires<=?", Date.now()),
				stmt(
					"INSERT OR REPLACE INTO calendar_grants(state,group_id,owner,provider,proof,member,expires) VALUES(?,?,?,?,?,?,?)",
					state,
					group,
					owner,
					provider,
					proof,
					member,
					Date.now() + 600000,
				),
			]);
		},
		consume: (owner: string, state: string, proof: string) =>
			stmt(
				"DELETE FROM calendar_grants WHERE state=? AND group_id=? AND owner=? AND proof=? AND expires>? RETURNING member,provider",
				state,
				group,
				owner,
				proof,
				Date.now(),
			).first<{ member: string | null; provider: Provider }>(),
		async save(row: Connection, items: { id: string; summary: string }[]) {
			const { member, id, subject, email, token, writable } = row;
			await db.batch([
				stmt("DELETE FROM google_connections WHERE member=? AND subject=?", member, subject),
				stmt(
					"INSERT INTO google_connections(id,member,subject,email,token,writable) VALUES(?,?,?,?,?,?)",
					id,
					member,
					subject,
					email,
					token,
					writable,
				),
				...items.map((i) =>
					stmt(
						"INSERT INTO user_calendars(ref,connection,remote_id,label) VALUES(?,?,?,?)",
						crypto.randomUUID(),
						id,
						i.id,
						i.summary,
					),
				),
			]);
		},
		async accounts(member: string) {
			const accounts = await stmt(
				"SELECT id AS ref,email,writable FROM google_connections WHERE member=? ORDER BY email",
				member,
			).all<{ ref: string; email: string; writable: number }>();
			const items = await stmt(
				"SELECT c.ref,c.connection,c.label,c.sharing,c.version FROM user_calendars c JOIN google_connections g ON g.id=c.connection WHERE g.member=? ORDER BY c.label",
				member,
			).all<CalendarItem & { connection: string }>();
			return accounts.results.map((a) => ({
				...a,
				writable: !!a.writable,
				calendars: items.results
					.filter((i) => i.connection === a.ref)
					.map(({ ref, label, sharing, version }) => ({ ref, label, sharing, version })),
			}));
		},
		async share(member: string, ref: string, sharing: Sharing, version: number) {
			const r = await stmt(
				"UPDATE user_calendars SET sharing=?,version=version+1 WHERE ref=? AND version=? AND connection IN (SELECT id FROM google_connections WHERE member=?)",
				sharing,
				ref,
				version,
				member,
			).run();
			if (!r.meta.changes) throw Error("Stale selection");
		},
		async remove(member: string, ref: string) {
			const r = await stmt(
				"DELETE FROM google_connections WHERE member=? AND id=?",
				member,
				ref,
			).run();
			if (!r.meta.changes) throw Error("Unavailable");
		},
		unlink: (member: string) =>
			stmt("DELETE FROM family_members WHERE group_id=? AND id=?", group, member).run(),
		async shared() {
			return (
				await stmt(
					`${sourceQuery} AND c.sharing IN ('busy','details') ORDER BY c.ref LIMIT 11`,
					group,
				).all<Source>()
			).results;
		},
		personal: (member: string, ref: string) =>
			stmt(
				`${sourceQuery} AND g.member=? AND c.ref=? AND c.sharing!='off'`,
				group,
				member,
				ref,
			).first<Source>(),
	};
}
