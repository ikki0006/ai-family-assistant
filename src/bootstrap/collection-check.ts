import { due, evidence, refresh } from "../application/proactive/refresh";
import {
	applyClosure,
	collectionOpportunity,
	districtClosed,
	districts,
	holidayUrl,
	holidays,
} from "../application/reminder/collection-check";
import { collectionTarget } from "../application/reminder/garbage-reminder";
import { fresh } from "../domain/proactive/schedule";
import { createGarbageScheduleStore } from "../infrastructure/persistence/d1/garbage-schedule";
import { publicChecks, recordCheck } from "../infrastructure/persistence/d1/public-checks";
import { nerimaTables } from "../infrastructure/public/nerima";
type Bindings = { DB?: D1Database; LINE_ALLOWED_GROUP_ID?: string; JOBS_QUEUE?: Queue };

export function collectionStore(db: D1Database, group: string, scheduled?: number) {
	return {
		async load() {
			const schedule = await createGarbageScheduleStore(db).load();
			if (!schedule) return null;
			if (!collectionOpportunity(Date.now(), null)) return schedule;
			const result = applyClosure(
				schedule,
				await publicChecks(db, group, "collection")
					.load()
					.catch(() => null),
				Date.now(),
			);
			const target = scheduled && collectionTarget(scheduled);
			if (
				result.closureYear &&
				scheduled &&
				target &&
				holidays(result.closureYear).includes(target.date)
			)
				await recordCheck(
					db,
					group,
					"collection",
					`use/${Math.floor(scheduled / 3600000)}`,
					"reused",
					Date.now(),
				);
			return result;
		},
	};
}
export async function checkCollection(
	env: Bindings,
	group: string,
	tick: number,
	mode: "schedule" | "run" | "request",
) {
	const db = env.DB;
	if (!db || !group || env.LINE_ALLOWED_GROUP_ID?.trim() !== group || !fresh(tick, Date.now()))
		return;
	const explicit = mode === "request";
	if (!collectionOpportunity(tick, null, explicit)) return;
	const store = publicChecks(db, group, "collection");
	const state = await store.load();
	const op = collectionOpportunity(tick, state, explicit);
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
	const source = createGarbageScheduleStore(db);
	const baseline = await source.load();
	if (
		!baseline ||
		!holidays(Number(op.scope)).some((d) => d >= baseline.validFrom && d <= baseline.validThrough)
	)
		return;
	const enabled = async () => JSON.stringify(await source.load()) === JSON.stringify(baseline);
	if (mode === "schedule") {
		await env.JOBS_QUEUE?.send({ type: "collection-check", groupId: group, tick });
		return;
	}
	return refresh(
		store,
		op,
		async () => {
			const year = Number(op.scope);
			const tables = await nerimaTables(holidayUrl, year, districts);
			if (!districts.every((d, i) => districtClosed(tables[i] ?? "", d, year))) return null;
			return { value: "closed", expires: op.until };
		},
		enabled,
	);
}

export async function holidayReference(env: Bindings, group: string, date: string) {
	const now = Date.now();
	const op = collectionOpportunity(now, null, true);
	if (!env.DB || !op || !holidays(Number(op.scope)).includes(date)) return;
	const store = publicChecks(env.DB, group, "collection");
	const initial = await store.load().catch(() => null);
	if (
		!initial &&
		!(await createGarbageScheduleStore(env.DB)
			.load()
			.catch(() => null))
	)
		return;
	await checkCollection(env, group, now, "request");
	const state = await store.load();
	const record = evidence(state, op.scope, Date.now());
	const known = record?.value === "closed";
	const status =
		state?.status === "active" ? "確認中" : state?.status === "failed" ? "再取得失敗" : "資料不足";

	return {
		url: holidayUrl,
		checked: record?.checked,
		content: known
			? `${state?.status === "ready" ? "" : `前回確認時の情報。最新状況は${status}`}練馬区の全地区の一覧で${op.scope}年12月31日から翌年1月3日まで資源回収・ごみ収集は休止。それ以外の日は地区・品目別で未確認。`
			: `練馬区の年末年始の収集予定は${status}。収集の有無は未確認。`,
	};
}
