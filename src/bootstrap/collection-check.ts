import { due, evidence, refresh } from "../application/proactive/refresh";
import {
	type PublishedChanges,
	applyClosure,
	collectionOpportunity,
	commonBreak,
	confirmedPeriod,
	districts,
	holidayUrl,
	reviewWindow,
	verifiedMoves,
} from "../application/reminder/collection-check";
import { type Period, covers } from "../domain/reminders/period";
import { rules } from "../infrastructure/persistence/d1/memory-rules";

import {
	CALENDAR_URL,
	collectionOn,
	describeTransfers,
} from "../application/reminder/garbage-reminder";
import { formatJst } from "../core/jst";
import { fresh } from "../domain/proactive/schedule";
import { briefingSettings } from "../infrastructure/persistence/d1/briefings";
import { publicChecks, recordCheck } from "../infrastructure/persistence/d1/public-checks";
import { nerimaTables } from "../infrastructure/public/nerima";
import { collectionArea } from "./collection-area";
type Bindings = { DB?: D1Database; LINE_ALLOWED_GROUP_ID?: string; JOBS_QUEUE?: Queue };

export function collectionStore(
	db: D1Database,
	group: string,
	day?: string,
): import("../application/ports/garbage-schedule").GarbageScheduleStore {
	return {
		async load() {
			const area = await collectionArea(db, group, day ?? formatJst(Date.now()).slice(0, 10));
			const schedule = await area.load();
			if (!(await area.current())) return null;
			if (!schedule) return null;
			const pauses = (await rules(db, group, "pause"))
				.filter((r) => r.target === `collection/${area.suffix}`)
				.map(({ from, through }) => ({ from, through }));
			const local = pauses.length ? { ...schedule, pauses } : schedule;
			if (!collectionOpportunity(Date.now(), null) && formatJst(Date.now()).slice(5, 7) !== "01")
				return local;
			const result = applyClosure(
				local,
				await publicChecks(db, group, "collection")
					.load()
					.catch(() => null),
				Date.now(),
				area.suffix,
			);

			if (day && covers(result.closure, day))
				await recordCheck(db, group, "collection", `use/${day}`, "reused", Date.now());
			return (await area.current()) ? result : null;
		},
	};
}
// Source adapters supply either a common closure or a complete, area-bound list of changes.
type ReadPublication = (
	year: number,
	scope: string,
) => Promise<Period | PublishedChanges | undefined>;
const nerimaClosure: ReadPublication = async (year) =>
	commonBreak(await nerimaTables(holidayUrl, year, districts), year);
export async function checkCollection(
	env: Bindings,
	group: string,
	tick: number,
	mode: "schedule" | "run" | "request",
	read: ReadPublication = nerimaClosure,
) {
	const db = env.DB;
	if (!db || !group || env.LINE_ALLOWED_GROUP_ID?.trim() !== group || !fresh(tick, Date.now()))
		return;
	const area = await collectionArea(db, group, formatJst(tick).slice(0, 10));
	const queue = async () => {
		await env.JOBS_QUEUE?.send({ type: "collection-check", groupId: group, tick });
	};
	if (area.update && mode !== "request") {
		const queued = await area.update(tick, mode === "schedule" ? queue : undefined);
		if (queued) return;
	}
	return checkSeason(db, group, tick, area, mode, queue, read);
}
async function checkSeason(
	db: D1Database,
	group: string,
	tick: number,
	area: Awaited<ReturnType<typeof collectionArea>>,
	mode: string,
	queue: () => Promise<void>,
	read: ReadPublication,
) {
	const explicit = mode === "request";
	if (!collectionOpportunity(tick, null, explicit)) return;
	const store = publicChecks(db, group, "collection");
	const state = await store.load();
	const op = collectionOpportunity(tick, state, explicit, area.suffix);
	if (!op) {
		if (explicit)
			await recordCheck(
				db,
				group,
				"collection",
				`request/${Math.floor(tick / 3600000)}`,
				"reused",
				tick,
			);
		return;
	}
	if (!due(state, op, tick)) return;
	const baseline = await area.load();
	const year = Number(op.scope.slice(0, 4));
	if (
		!baseline ||
		reviewWindow(year).through < baseline.validFrom ||
		reviewWindow(year).from > baseline.validThrough
	)
		return;
	const enabled = async () =>
		(await area.current()) &&
		JSON.stringify(await (await collectionArea(db, group, formatJst(tick).slice(0, 10))).load()) ===
			JSON.stringify(baseline);
	if (mode === "schedule") return queue();
	return refresh(
		store,
		op,
		async () => {
			const value = await read(year, op.scope);
			if (value && "moves" in value)
				return verifiedMoves(value, op.scope) ? { value, expires: op.until } : null;
			return value
				? { value, expires: Date.parse(`${value.through}T00:00:00+09:00`) + 86400000 }
				: null;
		},
		enabled,
	);
}

export async function currentCollectionReply(
	env: Bindings,
	group: string,
	date: string,
	allowed?: () => boolean,
) {
	const db = env.DB;
	if (!db || !(await briefingSettings(db, group).load()).locationVersion) return;
	const reference = await holidayReference(env, group, date, allowed);
	const schedule = await collectionStore(db, group, date).load();
	const result = schedule && collectionOn(schedule, new Date(date));
	if (!result || result.unconfirmed)
		return {
			text: "現在の地区の収集日程は未確認です。町丁目までで特定できない場合は案内を保留します。",
			choices: [],
		};
	const labels = result.labels.join("・") || "収集なし";
	return {
		text: `現在の家族の拠点では、${date}は${labels}です。${describeTransfers(result.moves)}\n${reference?.url ?? CALENDAR_URL}`,
		choices: [],
	};
}
export async function holidayReference(
	env: Bindings,
	group: string,
	date: string,
	allowed = () => true,
) {
	const now = Date.now();
	const op = collectionOpportunity(now, null, true);
	if (!env.DB || !op || !covers(reviewWindow(Number(op.scope)), date)) return;
	const area = await collectionArea(env.DB, group, date);
	const store = publicChecks(env.DB, group, "collection");
	const initial = await store.load().catch(() => null);
	if ((!initial || area.suffix) && !(await area.load().catch(() => null))) return;
	if (allowed())
		await checkCollection(env, group, now, "request", async (year, scope) =>
			allowed() ? nerimaClosure(year, scope) : undefined,
		);
	const state = await store.load();
	if (!(await area.current())) return;
	const record = evidence(state, op.scope + area.suffix, Date.now());
	const schedule = await collectionStore(env.DB, group, date).load();
	if (!(await area.current())) return;
	const changes = schedule?.moves;
	if (changes)
		return {
			url: holidayUrl,
			checked: record?.checked,
			content: `現在の地区の年末年始の振替を確認しました。${describeTransfers(changes)}その他は通常どおりです。`,
		};
	const known = confirmedPeriod(state, op.scope + area.suffix, Date.now());
	return {
		url: holidayUrl,
		checked: record?.checked,
		content: describeClosure(state, date, known),
	};
}
function describeClosure(
	state: import("../application/ports/public-checks").CheckState | null,
	date: string,
	known?: Period,
) {
	const status =
		state?.status === "active" ? "確認中" : state?.status === "failed" ? "再取得失敗" : "資料不足";

	return known && covers(known, date)
		? `${state?.status === "ready" ? "" : `前回確認時の情報。最新状況は${status}`}練馬区の全地区の一覧で${known.from}から${known.through}まで資源回収・ごみ収集は休止。それ以外の日は地区・品目別で未確認。`
		: `練馬区の年末年始の収集予定は${status}。収集の有無は未確認。`;
}
