import type { Rule, RuleApproval } from "../../../application/ports/memory-rule";
import { validPeriod } from "../../../domain/reminders/period";
const query = `SELECT m.id AS id,r.kind,r.target,r.starts AS "from",r.ends AS through,r.label
FROM memory_rules r JOIN long_term_memories m ON m.id=r.memory_id
WHERE m.group_id=? AND m.subject='family' AND (m.expires_at IS NULL OR m.expires_at>?)
AND r.kind=? ORDER BY r.starts DESC,r.ends ASC,m.updated_at DESC,m.id`;
export async function rules(db: D1Database, group: string, kind: Rule["kind"], now = Date.now()) {
	try {
		const { results } = await db.prepare(query).bind(group, now, kind).all<Rule & { id: string }>();
		return results.filter(validPeriod);
	} catch (error) {
		// During a staggered migration, the absence of the new table means no typed facts yet.
		if (
			error instanceof Error &&
			/no such table: (?:main\.)?(memory_rules|long_term_memories)\b/u.test(error.message)
		)
			return [];
		throw error;
	}
}
export async function priorRule(db: D1Database, group: string, rule: Rule) {
	return (
		(await rules(db, group, rule.kind)).find(
			(r) => r.target === rule.target && r.from === rule.from && r.through === rule.through,
		)?.id ?? null
	);
}
// The family DO serializes approvals. Check the original request and the replaced rule under its lock.
export async function saveRule(db: D1Database, group: string, change: RuleApproval, now: number) {
	const { rule, source, previous, description } = change;
	if (!validPeriod(rule) || previous !== (await priorRule(db, group, rule)))
		return "設定が変わったため保存しませんでした。";
	const id = crypto.randomUUID();
	const key = `explicit:rule:${source}`;
	const count = await db
		.prepare("SELECT COUNT(*) AS n FROM long_term_memories WHERE group_id=?")
		.bind(group)
		.first<number>("n");
	if (!previous && (count ?? 0) >= 200) return "長期記憶が上限です。不要な記憶を削除してください。";
	const expiry =
		rule.kind === "purpose" ? null : Date.parse(`${rule.through}T00:00:00+09:00`) + 86400000;
	if (expiry !== null && expiry <= now) return "適用期間が終了しています。";
	await db.batch([
		db.prepare("DELETE FROM long_term_memories WHERE group_id=? AND id=?").bind(group, previous),
		db
			.prepare(
				"INSERT INTO long_term_memories(id,group_id,subject,fact_key,text,source_ids,expires_at,updated_at) VALUES(?,?,'family',?,?,?,?,?)",
			)
			.bind(id, group, key, description, JSON.stringify([source]), expiry, now),
		db
			.prepare(
				"INSERT INTO memory_rules(memory_id,kind,target,starts,ends,label) VALUES(?,?,?,?,?,?)",
			)
			.bind(id, rule.kind, rule.target, rule.from, rule.through, rule.label),
	]);
	return `家族の設定として覚えました。\n${description}`;
}
