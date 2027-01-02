import type {
	ConversationMode,
	TurnExpectation,
} from "../../application/conversation/conversation";
import { type ReleaseSample, compareReleases } from "../../domain/proactive/release-review";
import type { ReminderReviewStats } from "../../domain/proactive/schedule";
import {
	type AreaReview,
	type ObservedTools,
	areas,
	isArea,
} from "../../domain/proactive/turn-review";
import { archiveAfter, rawLifetime } from "../../domain/threads/thread";
import { type TurnUsage, analysisCriteria, reviewCriteria } from "../ai/turn-usage";
import { diagnostics } from "../observability/diagnostics";
import type { FinanceInbox } from "./finance-inbox";
import { type ResumePoint, installReplyContext, resumePoint, savePoint } from "./reply-context";
import { installTargets, orderedItems, recordTargets, replyTargets } from "./reply-targets";
import { routingSignals } from "./routing-evidence";
import { installOnce } from "./schema-steps";

// Silence and a plain reply are reviewable. A pending operation or uncertain delivery never is.
const missed = `expected='once' AND effect='none' AND (address='direct' OR (address='continuation' AND proof IS NOT NULL)) AND
 ((route='observe' AND delivery='none') OR (route='respond' AND delivery='accepted'))`;

const followups = `followups AS (
 SELECT t.source,prior.source AS prior_source,t.reply_gap,coalesce(t.address='continuation' AND prior.asset_result IN ('available','limited')
 AND t.expected='assets' AND t.asset_result IS NULL AND t.effect='none'
 AND json_extract(t.observed,'$.assets')=0,0) AS asset_gap
 FROM turn_reviews t
 JOIN family_messages m ON m.id=t.source
 JOIN family_messages a ON a.id=t.proof AND a.role='assistant'
 JOIN family_messages u ON a.id LIKE 'answer:%' AND u.event_id=substr(a.id,8) AND u.role='user'
 JOIN turn_reviews prior ON prior.source=u.id
 JOIN thread_members original ON original.message_id=u.id
 JOIN thread_members follow ON follow.message_id=m.id AND follow.thread=original.thread
 WHERE u.at BETWEEN ?1 AND ?2 AND m.at BETWEEN ?1 AND ?2
 AND m.at>=a.at AND m.id NOT LIKE 'postback:%'
 AND prior.delivery='accepted'
 AND t.route IN ('respond','read') AND t.delivery='accepted'
 )`;

const eligible = `eligible AS (
 SELECT r.source, expected AS area,route,
 CASE WHEN expected='reply' THEN 1 ELSE json_extract(r.observed,'$.'||expected) END AS matched
 FROM turn_reviews r JOIN family_messages m ON m.id=r.source
 WHERE m.at BETWEEN ?1 AND ?2 AND expected NOT IN ('screening','pending','once','other','uncertain')
 AND (address='direct' OR (address='continuation' AND proof IS NOT NULL))
 AND ((route='observe' AND delivery='none' AND effect='none') OR
 (route IN ('respond','read') AND delivery='accepted' AND observed IS NOT NULL AND
 (effect IN ('none','other') OR (effect='unsearched' AND expected='search'))))
 )`;

const misses = `misses AS (
 SELECT source,'improvement:analysis' AS issue FROM followups WHERE asset_gap
 UNION ALL SELECT source,'improvement:area:'||area FROM eligible
 WHERE matched=0 AND (area!='assets' OR source NOT IN (SELECT source FROM turn_reviews WHERE asset_result IS NOT NULL)) AND source NOT IN (SELECT source FROM followups WHERE asset_gap)
 UNION ALL SELECT source,'improvement:plain' FROM turn_reviews r JOIN family_messages m ON m.id=r.source
 WHERE ${missed} AND route='respond' AND m.at BETWEEN ?1 AND ?2
 )`;

// A rejected proposal counts once per original request, however many tools were
// read or times it was retried. A deleted origin cannot fall back to the retry.
const discarded = `discarded AS (
 SELECT DISTINCT r.source, verified.origin AS request
 FROM turn_reviews r JOIN family_messages m ON m.id=r.source
 JOIN reply_targets verified ON verified.source=r.source AND verified.reply='answer:'||m.event_id
 JOIN thread_members original ON original.message_id=m.id
 JOIN thread_members a ON a.message_id=verified.reply AND a.thread=original.thread
 JOIN thread_members u ON u.message_id=verified.origin AND u.thread=original.thread
 LEFT JOIN monthly_references x ON x.source=r.source
 WHERE r.delivery='accepted' AND r.effect IN ('none','other') AND m.at BETWEEN ?1 AND ?2
 AND (x.source IS NULL OR verified.origin=x.origin)
 AND json_extract(r.trace,'$.ungrounded')=1
 AND (json_extract(r.trace,'$.stop')='plain' OR (
 json_extract(r.trace,'$.stop')='search' AND EXISTS(
 SELECT 1 FROM json_each(r.trace,'$.reads.search') WHERE value='included')))
 AND json_extract(r.trace,'$.failure') IS NULL
 AND (r.address='direct' OR (r.address='continuation' AND r.proof IS NOT NULL))
 AND r.source NOT IN (SELECT source FROM routing_signals)
 )`;

const validRelease = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

// One observation per source. No prompt, reply, calendar data or separate event log.
export class TurnReviews {
	constructor(
		private readonly sql: SqlStorage,
		private readonly finance: FinanceInbox,
	) {
		this.write(`CREATE TABLE IF NOT EXISTS turn_reviews(
source TEXT PRIMARY KEY REFERENCES family_messages(id) ON DELETE CASCADE,
proof TEXT REFERENCES family_messages(id) ON DELETE SET NULL,
route TEXT NOT NULL, address TEXT NOT NULL, effect TEXT NOT NULL,
delivery TEXT NOT NULL DEFAULT 'none', expected TEXT NOT NULL DEFAULT 'pending')`);
		this.write(`CREATE TABLE IF NOT EXISTS review_routing(
 source TEXT PRIMARY KEY REFERENCES turn_reviews(source) ON DELETE CASCADE,
 candidates TEXT,
 wrong TEXT REFERENCES family_messages(id) ON DELETE SET NULL,
 target TEXT REFERENCES family_messages(id) ON DELETE SET NULL,
 origin TEXT REFERENCES family_messages(id) ON DELETE SET NULL)`);
		this.write(`CREATE TABLE IF NOT EXISTS monthly_references(
 source TEXT PRIMARY KEY REFERENCES turn_reviews(source) ON DELETE CASCADE,
 origin TEXT REFERENCES family_messages(id) ON DELETE SET NULL,
 month TEXT NOT NULL, view TEXT NOT NULL)`);
		try {
			installOnce(sql, "reminder-review-links", () => {
				// Each confirmation has its own slot, even after "later".
				for (const [table, column] of [
					["turn_reviews", "followup"],
					["proposal_questions", "review_source"],
					["proposal_questions", "review_slot"],
				] as const) {
					if (
						sql.exec("SELECT 1 FROM pragma_table_info(?) WHERE name=?", table, column).toArray()
							.length
					)
						continue;
					const ref =
						column === "review_slot" ? "" : " REFERENCES family_messages(id) ON DELETE SET NULL";
					sql.exec(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT${ref}`);
				}
				return undefined;
			});
			installOnce(sql, "review-trace", () => {
				if (
					!sql.exec("SELECT 1 FROM pragma_table_info('turn_reviews') WHERE name='trace'").toArray()
						.length
				)
					sql.exec("ALTER TABLE turn_reviews ADD COLUMN trace TEXT");
				return undefined;
			});
			installOnce(sql, "review-observed", () => {
				if (
					!sql
						.exec("SELECT 1 FROM pragma_table_info('turn_reviews') WHERE name='observed'")
						.toArray().length
				)
					sql.exec("ALTER TABLE turn_reviews ADD COLUMN observed TEXT");
				return undefined;
			});
			installOnce(sql, "review-assets", () => {
				if (
					!sql
						.exec("SELECT 1 FROM pragma_table_info('turn_reviews') WHERE name='asset_result'")
						.toArray().length
				)
					sql.exec("ALTER TABLE turn_reviews ADD COLUMN asset_result TEXT");
				return undefined;
			});
			installOnce(sql, "review-reply-gap", () => {
				if (
					!sql
						.exec("SELECT 1 FROM pragma_table_info('turn_reviews') WHERE name='reply_gap'")
						.toArray().length
				)
					sql.exec("ALTER TABLE turn_reviews ADD COLUMN reply_gap TEXT");
				return undefined;
			});
			installOnce(sql, "review-analysis", () => {
				if (
					!sql
						.exec("SELECT 1 FROM pragma_table_info('turn_reviews') WHERE name='analysis_criteria'")
						.toArray().length
				)
					sql.exec("ALTER TABLE turn_reviews ADD COLUMN analysis_criteria TEXT");
				return undefined;
			});
			installOnce(sql, "review-inference-retries", () => {
				for (const name of ["retries", "recovered"]) {
					if (
						!sql
							.exec("SELECT 1 FROM pragma_table_info('turn_reviews') WHERE name=?", name)
							.toArray().length
					)
						sql.exec(`ALTER TABLE turn_reviews ADD COLUMN ${name} INTEGER`);
				}
				return undefined;
			});
			installOnce(sql, "review-releases", () => {
				for (const column of ["release", "criteria", "calls", "priced", "nano_usd"]) {
					if (
						!sql
							.exec("SELECT 1 FROM pragma_table_info('turn_reviews') WHERE name=?", column)
							.toArray().length
					) {
						const type = column === "release" || column === "criteria" ? "TEXT" : "INTEGER";
						sql.exec(`ALTER TABLE turn_reviews ADD COLUMN ${column} ${type}`);
					}
				}
				return undefined;
			});
			installOnce(sql, "turn-correction", () => {
				sql.exec("ALTER TABLE turn_reviews ADD COLUMN corrected INTEGER NOT NULL DEFAULT 0");
				return undefined;
			});
			installOnce(sql, "turn-external", () => {
				sql.exec("ALTER TABLE turn_reviews ADD COLUMN external TEXT DEFAULT 'legacy'");
				return undefined;
			});
			installTargets(sql);
			installReplyContext(sql);
		} catch {
			diagnostics.failure("conversation_review_failed");
		}
	}
	// An accepted reply is not required for a user's restriction to apply.
	// Missing rows (including failed review writes) must not act as permission.
	externalScope(thread: string, source: string) {
		try {
			const rows = this.sql
				.exec<{
					id: string;
					external: string | null;
					restricted: number;
					searched: number;
					reply: string;
				}>(
					`SELECT m.id,'answer:'||m.event_id AS reply,r.external,(r.delivery='accepted' AND EXISTS(SELECT 1 FROM json_each(r.trace,'$.reads.search') WHERE value='included')) searched, EXISTS(SELECT 1 FROM reply_targets p WHERE p.source=m.id AND p.local_only=1) restricted
 FROM thread_members t JOIN family_messages m ON m.id=t.message_id
 LEFT JOIN turn_reviews r ON r.source=m.id
 WHERE t.thread=? AND m.role='user' AND (m.id=? OR (m.id NOT LIKE 'postback:%' AND r.route IS NOT 'observe'))`,
					thread,
					source,
				)
				.toArray();
			const current = rows.find((r) => r.id === source);
			if (!current || !current.external || current.external === "unknown") return;
			const limits = rows.filter((r) => r.external === "local" || r.restricted);
			return {
				policy: current.external,
				limits: limits.map((r) => r.id),
				review: rows
					.filter(
						(r) => r.external === "review" || (r.id !== source && r.external === "reuse_only"),
					)
					.map((r) => r.id),
				missing: rows.filter((r) => !r.external || r.external === "unknown").map((r) => r.id),
				searched: rows.filter((r) => r.searched).map((r) => r.reply),
			};
		} catch {
			diagnostics.failure("conversation_review_failed");
			return;
		}
	}
	resume(thread: string, before: number, quote?: string) {
		try {
			return resumePoint(this.sql, thread, before, quote);
		} catch {
			diagnostics.failure("conversation_review_failed");
			return;
		}
	}
	rememberPoint(
		reply: string,
		source: string,
		trace: import("../observability/diagnostics").ConversationLog["trace"],
		prior?: ResumePoint,
	) {
		try {
			savePoint(this.sql, reply, source, trace, prior);
		} catch {
			diagnostics.failure("conversation_review_failed");
		}
	}
	targets(thread: string, reply: string) {
		try {
			return replyTargets(this.sql, thread, reply);
		} catch {
			diagnostics.failure("conversation_review_failed");
			return [];
		}
	}
	order(thread: string, reply?: string) {
		return orderedItems(this.sql, thread, reply);
	}
	rememberTargets(
		reply: string,
		source: string,
		reads: ReadonlySet<string>,
		local: boolean,
		items?: Parameters<typeof recordTargets>[5],
	) {
		try {
			recordTargets(this.sql, reply, source, reads, local, items);
		} catch {
			diagnostics.failure("conversation_review_failed");
		}
	}
	private write(statement: string, ...params: (string | number | null)[]) {
		try {
			this.sql.exec(statement, ...params);
		} catch {
			diagnostics.failure("conversation_review_failed");
		}
	}
	start(
		source: string,
		route: ConversationMode | "unavailable",
		address: "direct" | "continuation" | "passive",
		review: boolean,
		proof?: string,
		quote?: string,
		release?: string,
		replyGap?: "context" | "initiative",
		external?: string,
		corrected = false,
	) {
		this.write(
			`INSERT OR IGNORE INTO turn_reviews(source,route,address,effect,expected,proof,release,criteria,reply_gap,analysis_criteria,external,corrected)
SELECT id,?,?,?,?,?,?,?,?,?,?,? FROM family_messages WHERE id=? AND role='user'`,
			route,
			address,
			route === "observe" ? "none" : "pending",
			review && !source.startsWith("postback:") ? "pending" : "screening",
			proof ?? null,
			release && validRelease.test(release) ? release : null,
			reviewCriteria,
			replyGap ?? null,
			analysisCriteria,
			external ?? null,
			Number(corrected),
			source,
		);
		if (quote)
			this.write(
				`UPDATE turn_reviews SET followup=(
 SELECT message_id FROM thread_members JOIN proposal_questions USING(message_id)
 WHERE line_id=? AND review_source IS NOT NULL)
 WHERE source=? AND followup IS NULL`,
				quote,
				source,
			);
	}
	investigationKey(lineId: string, now: number) {
		return this.proposal(lineId, now)?.candidate;
	}
	private proposal(lineId: string, now: number) {
		try {
			return this.sql
				.exec<{ candidate: string; at: number }>(
					`SELECT d.candidate,d.at FROM thread_members t JOIN proposal_questions q USING(message_id)
 JOIN family_deliveries d ON d.slot=q.review_slot
 WHERE t.line_id=? AND q.review_source IS NULL AND d.status='sent' AND d.at BETWEEN ? AND ?`,
					lineId,
					now - rawLifetime,
					now,
				)
				.toArray()[0];
		} catch {
			diagnostics.failure("conversation_review_failed");
		}
	}
	// Local references only. A missing candidate set means the comparison is not valid.
	routing(source: string, offered?: string[], correction?: { wrong: string; target: string }) {
		this.write(
			"INSERT OR IGNORE INTO review_routing(source,candidates,wrong,target) VALUES(?,?,?,?)",
			source,
			offered ? JSON.stringify(offered) : null,
			correction?.wrong ?? null,
			correction?.target ?? null,
		);
	}
	resuming(source: string, origin: string) {
		this.write("UPDATE review_routing SET origin=? WHERE source=?", origin, source);
	}
	// Count independent requests, never multiple reactions to the same answer.
	repeatedIssues(now: number, active: string) {
		if (!validRelease.test(active)) return [];
		const rows = this.sql
			.exec<{ issue: string }>(
				`WITH ${followups}, ${eligible}, ${misses}, ${routingSignals}, ${discarded}, generic AS (
 SELECT source,issue FROM misses
 UNION ALL SELECT source,'improvement:area:'||area FROM eligible WHERE route='observe'
 UNION ALL SELECT source,'improvement:silent' FROM turn_reviews r JOIN family_messages m ON m.id=r.source
 WHERE ${missed} AND route='observe' AND m.at BETWEEN ?1 AND ?2
 UNION ALL SELECT prior_source,'improvement:'||f.reply_gap FROM followups f
 JOIN turn_reviews t ON t.source=f.source
 WHERE f.reply_gap IN ('context','initiative') AND NOT f.asset_gap
 AND t.release=?3 AND t.effect IN ('none','other','question')
 AND NOT EXISTS (SELECT 1 FROM misses WHERE source IN (f.source,f.prior_source))
 )
 SELECT issue FROM (
 SELECT source,source AS request,issue FROM routing_signals
 UNION ALL SELECT source,request,'improvement:grounding' FROM discarded
 UNION ALL SELECT source,source,issue FROM generic
 WHERE source NOT IN (SELECT source FROM routing_signals UNION SELECT source FROM discarded)
 ) s JOIN turn_reviews r ON r.source=s.source
 WHERE r.release=?3 AND r.criteria=?4 AND r.route!='unavailable'
 AND r.effect NOT IN ('unknown','limited','pending') AND r.source NOT LIKE 'postback:%'
 AND (issue!='improvement:analysis' OR (r.analysis_criteria=?5 AND EXISTS (
 SELECT 1 FROM followups f JOIN turn_reviews p ON p.source=f.prior_source
 WHERE f.source=s.source AND p.release=?3 AND p.analysis_criteria=?5)))
 GROUP BY issue HAVING count(DISTINCT s.request)>=2
 ORDER BY issue='improvement:analysis' DESC,count(DISTINCT s.request) DESC,issue`,
				now - rawLifetime,
				now,
				active,
				reviewCriteria,
				analysisCriteria,
			)
			.toArray();
		return rows.map((row) => row.issue);
	}

	// Rebuild only the angle of investigation. No text, ids or new evidence after delivery.
	investigationHint(lineId: string, now: number) {
		const proposal = this.proposal(lineId, now);
		if (!proposal) return;
		try {
			return this.sql
				.exec<{ reply_gap: string }>(
					`WITH ${followups}, ${eligible}, ${misses}
 SELECT f.reply_gap FROM misses JOIN followups f ON f.prior_source=misses.source
 JOIN family_messages m ON m.id=f.source
 WHERE issue=?3 AND f.reply_gap IN ('context','initiative') ORDER BY m.at DESC,m.id LIMIT 1`,
					now - rawLifetime,
					proposal.at,
					proposal.candidate,
				)
				.toArray()[0]?.reply_gap;
		} catch {
			diagnostics.failure("conversation_review_failed");
		}
	}
	confirmation(source: string | null, message: string, slot: string) {
		this.write(
			"UPDATE proposal_questions SET review_source=?,review_slot=? WHERE message_id=? AND review_slot IS NULL",
			source,
			slot,
			message,
		);
	}
	classify(items: TurnExpectation[]) {
		for (const { source, expected } of items) {
			this.write(
				`UPDATE turn_reviews SET expected=CASE
 WHEN expected='screening' AND ?='uncertain' THEN 'other'
 WHEN source LIKE 'postback:%' AND ?='once' THEN 'other'
 ELSE ? END,
 analysis_criteria=CASE WHEN analysis_criteria=? THEN analysis_criteria END,
 criteria=CASE WHEN criteria=? THEN criteria END WHERE source=? AND expected IN ('pending','screening')`,
				expected,
				expected,
				expected,
				analysisCriteria,
				reviewCriteria,
				source,
			);
		}
	}
	usage(source: string, release: string, usage: TurnUsage) {
		this.write(
			"UPDATE turn_reviews SET calls=?,priced=?,nano_usd=?,retries=?,recovered=? WHERE source=? AND release=? AND calls IS NULL",
			usage.calls,
			usage.priced,
			usage.nanoUsd,
			usage.retries,
			usage.recovered,
			source,
			release,
		);
	}

	comparison(now: number, active?: string) {
		if (!active || !validRelease.test(active)) return null;
		try {
			const rows = this.sql
				.exec<ReleaseSample>(
					`WITH recent AS (
 SELECT r.*,m.at,
 (expected='once' AND delivery!='unknown' AND (
 (route='observe' AND effect='none' AND delivery='none') OR
 (route='respond' AND delivery='accepted' AND effect IN ('none','question','registered')))) AS evaluated
 FROM turn_reviews r JOIN family_messages m ON m.id=r.source
 WHERE m.at BETWEEN ? AND ? AND release IS NOT NULL AND expected IN ('once','pending','uncertain')
 AND (address='direct' OR (address='continuation' AND proof IS NOT NULL))
), reactions AS (
 SELECT q.review_source AS source, count(*) AS sent, count(*) FILTER(WHERE d.reaction='dismiss') AS dismissed
 FROM proposal_questions q JOIN family_deliveries d ON d.slot=q.review_slot
 JOIN recent r ON r.source=q.review_source
 WHERE d.status='sent' AND d.at BETWEEN r.at AND ? GROUP BY q.review_source
)
SELECT release,min(at) AS first,max(at) AS last,min(criteria IS ?) AS comparable,
 sum(evaluated) AS evaluated,count(*) FILTER (WHERE ${missed}) AS missed,
 count(*) FILTER (WHERE expected='pending') AS pending,
 count(*) FILTER (WHERE expected!='pending' AND NOT evaluated) AS unknown,
 sum(coalesce(sent,0)) AS confirmations,sum(coalesce(dismissed,0)) AS dismissed,
 sum(coalesce(calls,0)) AS calls,sum(coalesce(priced,0)) AS priced,sum(coalesce(nano_usd,0)) AS nanoUsd,
 count(*) FILTER (WHERE calls IS NULL) AS unmetered
 FROM recent LEFT JOIN reactions USING(source) GROUP BY release`,
					now - rawLifetime,
					now,
					now,
					reviewCriteria,
				)
				.toArray();
			return compareReleases(active, rows);
		} catch {
			diagnostics.failure("conversation_review_failed");
			return null;
		}
	}
	open(now: number) {
		return this.sql
			.exec<{
				id: string;
				event: string;
				at: number;
				day: string;
				role: "user";
				thread: string;
				version: number;
			}>(
				`SELECT m.id,m.event_id AS event,m.at,m.day,m.role,s.thread,t.version
 FROM turn_reviews r JOIN family_messages m ON m.id=r.source
 JOIN thread_sources s ON s.message_id=m.id JOIN threads t ON t.id=s.thread
 WHERE ${missed}
 AND s.summarized=1 AND t.status IN ('active','waiting') AND m.at>? AND m.at<=?
 AND NOT EXISTS (SELECT 1 FROM family_messages f LEFT JOIN thread_sources n ON n.message_id=f.id
 WHERE f.role='user' AND f.id!=m.id AND f.at>=m.at AND (n.thread=s.thread OR n.thread IS NULL))
 AND NOT EXISTS (SELECT 1 FROM quick_replies q JOIN thread_members a ON a.message_id=json_extract(q.payload,'$.origin')
 WHERE a.thread=s.thread AND q.expires>? AND json_extract(q.payload,'$.kind') IN ('change','research','erase'))
 ORDER BY m.at DESC LIMIT 8`,
				now - archiveAfter,
				now - 15 * 60000,
				now,
			)
			.toArray();
	}
	// Count only verified pairs on the active deployment. No observation is not a success.
	analysis(now: number, active?: string) {
		if (!active || !validRelease.test(active)) return null;
		try {
			const row = this.sql
				.exec<{ evaluated: number; missed: number }>(
					`WITH ${followups}
SELECT count(DISTINCT f.source) AS evaluated,
 count(DISTINCT f.source) FILTER (WHERE f.asset_gap) AS missed
 FROM followups f JOIN turn_reviews t ON f.source=t.source
 JOIN turn_reviews prior ON prior.source=f.prior_source
 WHERE t.release=?3 AND prior.release=?3
 AND t.analysis_criteria=?4 AND prior.analysis_criteria=?4
 AND t.address='continuation' AND prior.asset_result IN ('available','limited')
 AND (f.asset_gap OR t.asset_result IN ('available','limited','empty'))`,
					now - rawLifetime,
					now,
					active,
					analysisCriteria,
				)
				.one();
			return row.evaluated ? row : null;
		} catch {
			diagnostics.failure("conversation_review_failed");
			return null;
		}
	}
	secretary(now: number): import("../../domain/proactive/schedule").SecretaryReview | null {
		try {
			const stats = this.sql
				.exec<import("../../domain/proactive/schedule").SecretaryReview>(
					`WITH concluded AS (
 SELECT j.status,CASE WHEN j.checked IS NOT NULL THEN json_extract(j.workflow,'$.notice') END AS notice,
 json_type(j.workflow,'$.verify') AS verification,
 json_extract(j.workflow,'$.replans') AS replans
 FROM research_jobs j JOIN research_runs r ON r.job=j.id AND r.version=j.version
 WHERE r.at BETWEEN ?1 AND ?2 AND j.status IN ('completed','failed') AND j.workflow IS NOT NULL
 ), classified AS (
 SELECT *, coalesce(notice,'') IN ('incomplete','insufficient','malformed','disallowed','exhausted') AS stopped FROM concluded
 ), ${followups}, jobs AS (
 SELECT count(*) FILTER (WHERE status='completed') AS completed,
 count(*) FILTER (WHERE status='completed' AND verification='object') AS verified,
 count(*) FILTER (WHERE replans>0) AS replanned,
 count(*) FILTER (WHERE status='failed' AND stopped) AS incomplete,
 count(*) FILTER (WHERE notice='insufficient') AS insufficient,
 count(*) FILTER (WHERE notice='malformed') AS malformed,
 count(*) FILTER (WHERE notice='disallowed') AS disallowed,
 count(*) FILTER (WHERE notice='exhausted') AS exhausted,
 count(*) FILTER (WHERE status='failed' AND NOT stopped) AS failed,
 (SELECT count(DISTINCT source) FROM followups WHERE asset_gap) AS assetFollowups,
 (SELECT count(DISTINCT prior_source) FROM followups WHERE reply_gap='context' AND NOT asset_gap) AS contextMisses,
 (SELECT count(DISTINCT prior_source) FROM followups WHERE reply_gap='initiative' AND NOT asset_gap) AS initiativeMisses,
 (SELECT count(DISTINCT candidate) FROM family_deliveries WHERE status='sent'
 AND at BETWEEN ?1 AND ?2 AND reaction='dismiss' AND candidate NOT LIKE 'improvement:%') AS dismissed
 FROM classified
 ), turns AS (
 SELECT count(*) FILTER (WHERE asset_result='failed') AS assetFailures,
 count(*) FILTER (WHERE asset_result IN ('available','limited')) AS assetAvailable,
 count(*) FILTER (WHERE asset_result='limited' AND delivery='accepted') AS assetLimited,
 count(*) FILTER (WHERE asset_result='empty') AS assetEmpty,
 count(*) FILTER (WHERE calls>0 AND retries IS NOT NULL) AS inferenceTurns,
 coalesce(sum(calls) FILTER (WHERE retries IS NOT NULL),0) AS inferenceCalls,
 coalesce(sum(retries),0) AS retryCalls,
 count(*) FILTER (WHERE calls-retries>=5) AS heavyTurns,
 count(*) FILTER (WHERE retries>0) AS retriedTurns,
 count(*) FILTER (WHERE recovered>0) AS recoveredTurns
 FROM turn_reviews t JOIN family_messages m ON t.source=m.id WHERE m.at BETWEEN ?1 AND ?2
 ) SELECT * FROM jobs CROSS JOIN turns`,
					now - rawLifetime,
					now,
				)
				.one();
			return { ...stats, statementFailures: this.finance.failures(now) };
		} catch {
			diagnostics.failure("conversation_review_failed");
			return null;
		}
	}
	stats(now: number): ReminderReviewStats | null {
		try {
			const since = now - rawLifetime;
			// A snooze may lead to another slot. Several replies to one slot must
			// not multiply sends or button reactions. Registration belongs to the
			// directly quoting turn, never to another event in the same thread.
			return this.sql
				.exec<ReminderReviewStats>(
					`WITH recent AS (
 SELECT r.*,m.at FROM turn_reviews r JOIN family_messages m ON m.id=r.source
 WHERE m.at BETWEEN ? AND ?
), replies AS (
 SELECT source,effect,followup,thread,at FROM recent JOIN thread_members ON message_id=source
 WHERE followup IS NOT NULL
), linked AS (
 SELECT d.slot,d.reaction,r.source AS reply,r.effect
 FROM proposal_questions q JOIN family_deliveries d ON d.slot=q.review_slot
 JOIN recent original ON original.source=q.review_source
 JOIN thread_members t ON t.message_id=q.message_id
 LEFT JOIN replies r ON r.followup=q.message_id AND r.thread=t.thread AND r.at>=d.at
 WHERE d.status='sent' AND d.at BETWEEN original.at AND ?
), turns AS (
 SELECT count(*) FILTER (WHERE expected='once') requests,
 count(*) FILTER (WHERE expected='pending') pending,
 count(*) FILTER (WHERE ${missed}) missed,
 count(*) FILTER (WHERE ${missed} AND route='observe') silent,
 count(*) FILTER (WHERE ${missed} AND route='respond') plain,
 count(*) FILTER (WHERE expected='uncertain' OR effect='unknown' OR delivery='unknown') uncertain
 FROM recent WHERE expected IN ('once','pending','uncertain') OR source IN (SELECT reply FROM linked)
), confirmations AS (
 SELECT count(DISTINCT slot) confirmations,
 count(DISTINCT slot) FILTER (WHERE reaction='helpful') helpful,
 count(DISTINCT slot) FILTER (WHERE reaction='later') later,
 count(DISTINCT slot) FILTER (WHERE reaction='dismiss') dismiss,
 count(reply) quoted,
 count(reply) FILTER (WHERE effect='registered') registered
 FROM linked
)
SELECT * FROM turns CROSS JOIN confirmations`,
					since,
					now,
					now,
				)
				.one();
		} catch {
			diagnostics.failure("conversation_review_failed");
			return null;
		}
	}
	// Direct and approved registrations use the same original LINE event key.
	registration(event: string, result: "registered" | "rejected" | "unknown") {
		this.write(
			`UPDATE turn_reviews SET effect=? WHERE source=(SELECT id FROM family_messages WHERE event_id=?) AND effect!='registered'`,
			result,
			event,
		);
	}
	sending(source: string) {
		this.write(
			"UPDATE turn_reviews SET delivery='unknown' WHERE source=? AND delivery='none'",
			source,
		);
	}
	hasMonthly(thread: string, before: number) {
		return this.monthly(thread, before, undefined, 1).length > 0;
	}
	interrupted(thread: string, current: string, previous?: string) {
		if (!previous) return true;
		return (
			this.sql
				.exec(
					`SELECT 1 FROM thread_members t JOIN family_messages m ON m.id=t.message_id
 JOIN turn_reviews r ON r.source=m.id
 LEFT JOIN thread_members a ON a.message_id='answer:'||m.event_id AND a.thread=t.thread
 WHERE t.thread=? AND m.role='user' AND m.rowid>(SELECT rowid FROM family_messages WHERE id=?)
 AND m.id<>? AND (r.corrected=1 OR (r.asset_result IS NOT NULL AND (r.delivery<>'accepted' OR a.message_id IS NULL))) LIMIT 1`,
					thread,
					previous,
					current,
				)
				.toArray().length > 0
		);
	}
	monthly(thread: string, before: number, quote?: string, limit = 41, goal?: string) {
		return this.sql
			.exec<{
				source: string;
				reply: string;
				corrected: number;
				origin: string | null;
				month: string | null;
				view: string | null;
			}>(
				`SELECT r.source,r.corrected,a.id AS reply,x.month,x.view,origin.message_id AS origin
 FROM thread_members t JOIN family_messages m ON m.id=t.message_id
 JOIN turn_reviews r ON r.source=m.id
 JOIN family_messages a ON a.id='answer:'||m.event_id AND a.role='assistant'
 JOIN thread_members response ON response.message_id=a.id AND response.thread=t.thread
 LEFT JOIN monthly_references x ON x.source=r.source
 LEFT JOIN thread_members origin ON origin.message_id=x.origin AND origin.thread=t.thread
 WHERE t.thread=?1 AND m.role='user' AND r.delivery='accepted'
 AND r.asset_result IN ('available','limited','empty') AND a.at<=?2 AND m.at<=?2
 AND (?3 IS NULL OR ?3 IN (m.id,a.id,response.line_id))
 AND (?5 IS NULL OR m.rowid>=(SELECT rowid FROM family_messages WHERE id=?5))
 ORDER BY m.rowid DESC LIMIT ?4`,
				thread,
				before,
				quote ?? null,
				limit,
				goal ?? null,
			)
			.toArray();
	}
	assetResult(
		source: string,
		result: import("../../core/diagnostics").AssetResult,
		target?: { month: string; view: string; origin: string },
	) {
		if (target && result !== "failed")
			this.write(
				"INSERT OR IGNORE INTO monthly_references(source,origin,month,view) VALUES(?,?,?,?)",
				source,
				target.origin,
				target.month,
				target.view,
			);
		this.write(
			"UPDATE turn_reviews SET asset_result=? WHERE source=? AND asset_result IS NULL",
			result,
			source,
		);
	}
	answeredWithLimit(source: string) {
		try {
			return !!this.sql
				.exec(
					"SELECT 1 FROM turn_reviews WHERE source=? AND effect='limited' AND delivery='accepted'",
					source,
				)
				.toArray().length;
		} catch {
			diagnostics.failure("conversation_review_failed");
			return false;
		}
	}
	trace(source: string, trace: import("../observability/diagnostics").ConversationLog["trace"]) {
		this.write("UPDATE turn_reviews SET trace=? WHERE source=?", JSON.stringify(trace), source);
	}
	accepted(
		source: string,
		question: boolean,
		plain: boolean,
		observed: ObservedTools | null = {},
		correctedSearch = false,
		rateLimited = false,
	) {
		const result = rateLimited ? "limited" : question ? "question" : plain ? "none" : "other";
		this.write(
			`UPDATE turn_reviews SET delivery='accepted', observed=?,
effect=CASE WHEN effect='pending' THEN ? ELSE effect END
WHERE source=? AND delivery='unknown'`,
			observed === null ? null : JSON.stringify(observed),
			correctedSearch ? "unsearched" : result,
			source,
		);
	}
	outcomes(now: number) {
		try {
			return this.sql
				.exec<{
					observed: number;
					routing: number;
					read: number;
					answer: number;
					operation: number;
					delivery: number;
					incomplete: number;
				}>(
					`WITH turns AS (
 SELECT json_extract(trace,'$.failure') AS stage,json_extract(trace,'$.route') AS mode,
 json_extract(trace,'$.delivery') AS sent,json_extract(trace,'$.ungrounded') AS gap
 FROM turn_reviews JOIN family_messages m ON source=m.id
 WHERE m.at BETWEEN ? AND ? AND json_valid(trace))
 SELECT count(*) FILTER(WHERE mode='observe') observed,
 count(*) FILTER(WHERE stage='routing') routing,
 count(*) FILTER(WHERE stage='read') read,
 count(*) FILTER(WHERE stage='answer') answer,
 count(*) FILTER(WHERE stage='operation') operation,
 count(*) FILTER(WHERE sent='unknown') delivery,
 count(*) FILTER(WHERE gap=1) incomplete FROM turns`,
					now - rawLifetime,
					now,
				)
				.one();
		} catch {
			diagnostics.failure("conversation_review_failed");
			return null;
		}
	}
	areas(now: number, forProposal = false): AreaReview[] | null {
		try {
			const rows = this.sql
				.exec<{ area: string; silent: number; unused: number; handled: number }>(
					`WITH ${followups}, ${eligible}
 SELECT area,count(*) FILTER(WHERE route='observe') silent,
 count(*) FILTER(WHERE route!='observe' AND NOT matched) unused,
 count(*) FILTER(WHERE route!='observe' AND matched) handled
 FROM eligible WHERE ?3=0 OR source NOT IN (SELECT source FROM followups WHERE asset_gap)
 GROUP BY area ORDER BY silent+unused DESC,area`,
					now - rawLifetime,
					now,
					forProposal ? 1 : 0,
				)
				.toArray();
			return rows.flatMap(({ area, ...counts }) =>
				isArea(area) ? [{ area, label: areas[area], ...counts }] : [],
			);
		} catch {
			diagnostics.failure("conversation_review_failed");
			return null;
		}
	}
}
