import { rules } from "../infrastructure/persistence/d1/memory-rules";

import { CALENDAR_URL, type GarbageScheduleStore } from "../application/ports/garbage-schedule";
import { formatJst } from "../core/jst";
import { fresh } from "../domain/proactive/schedule";
import { collectionOn } from "../domain/reminders/collection";
import { briefingSettings } from "../infrastructure/persistence/d1/briefings";
import { collectionArea } from "./collection-area";
type Bindings = { DB?: D1Database; LINE_ALLOWED_GROUP_ID?: string; JOBS_QUEUE?: Queue };

export function collectionStore(db: D1Database, group: string, day?: string): GarbageScheduleStore {
	return {
		async load() {
			const area = await collectionArea(db, group, day ?? formatJst(Date.now()).slice(0, 10));
			const schedule = await area.load();
			if (!schedule) return null;
			const pauses = (await rules(db, group, "pause"))
				.filter((r) => r.target === `collection/${area.suffix}`)
				.map(({ from, through }) => ({ from, through }));
			if (!(await area.current())) return null;
			return pauses.length ? { ...schedule, pauses } : schedule;
		},
	};
}
export async function checkCollection(
	env: Bindings,
	group: string,
	tick: number,
	mode: "schedule" | "run",
) {
	const db = env.DB;
	if (!db || !group || env.LINE_ALLOWED_GROUP_ID?.trim() !== group || !fresh(tick, Date.now()))
		return;
	const area = await collectionArea(db, group, formatJst(tick).slice(0, 10));
	const queue = async () => {
		await env.JOBS_QUEUE?.send({ type: "collection-check", groupId: group, tick });
	};
	await area.update?.(tick, mode === "schedule" ? queue : undefined);
}

export async function currentCollectionReply(env: Bindings, group: string, date: string) {
	const db = env.DB;
	if (!db || !(await briefingSettings(db, group).load()).locationVersion) return;
	const schedule = await collectionStore(db, group, date).load();
	const result = schedule && collectionOn(schedule, new Date(date));
	if (!result)
		return {
			text: "現在の地区の収集日程は未確認です。町丁目までで特定できない場合は案内を保留します。",
			choices: [],
		};
	const labels = result.labels.join("・") || "収集なし";
	return {
		text: `現在の家族の拠点では、${date}は${labels}です。\n${CALENDAR_URL}`,
		choices: [],
	};
}
