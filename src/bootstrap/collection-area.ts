import { due, evidence, refresh } from "../application/proactive/refresh";
import { formatJst } from "../core/jst";
import { manualArea } from "../domain/proactive/home";
import type { Preferences } from "../domain/proactive/schedule";
import { briefingSettings } from "../infrastructure/persistence/d1/briefings";
import {
	createGarbageScheduleStore,
	garbageScheduleSchema,
} from "../infrastructure/persistence/d1/garbage-schedule";
import { publicChecks } from "../infrastructure/persistence/d1/public-checks";
import { fingerprint } from "../infrastructure/privacy/fingerprint";
import { nerimaWeekly } from "../infrastructure/public/nerima-weekly";

function fiscal(date: string) {
	return Number(date.slice(0, 4)) - (date.slice(5, 7) < "04" ? 1 : 0);
}
async function areaKey(p: Preferences) {
	if (!p.locationVersion) return "";
	return `/${await fingerprint(JSON.stringify([p.municipality, p.district, p.locationVersion]))}`;
}
export async function collectionArea(db: D1Database, group: string, day: string) {
	const repo = briefingSettings(db, group);
	const p = await repo.load();
	const suffix = await areaKey(p);
	const current = async () => suffix === (await areaKey(await repo.load()));
	const manual = manualArea(p) ? await createGarbageScheduleStore(db).load() : null;
	const district = p.municipality === "練馬区" && p.locationVersion ? p.district : undefined;
	if (!district || (manual && manual.validFrom <= day && day <= manual.validThrough)) {
		return { suffix, current, load: async () => manual, update: undefined };
	}
	const year = fiscal(day);
	const scope = String(year) + suffix;
	const op = {
		scope,
		window: day,
		until: Date.parse(`${year + 1}-04-01T00:00:00+09:00`),
		retryUnpublished: false,
	};
	const store = publicChecks(db, group, "district");
	return {
		suffix,
		current,
		async update(tick: number, queue?: () => Promise<void>) {
			const state = await store.load();
			if (evidence(state, scope, tick) || !due(state, op, tick)) return;
			if (queue) {
				await queue();
				return true;
			}
			await refresh(
				store,
				op,
				async () => {
					const value = await nerimaWeekly(district, year);
					return value ? { value, expires: op.until } : null;
				},
				async () => (await current()) && fiscal(formatJst(Date.now())) === year,
			);
		},
		async load() {
			const record = evidence(await store.load(), scope, Date.now());
			const result = garbageScheduleSchema.safeParse(record?.value);
			if (
				!result.success ||
				result.data.validFrom !== `${year}-04-01` ||
				result.data.validThrough !== `${year + 1}-03-31`
			)
				return null;
			const rules = result.data.rules.map(({ weeks, ...r }) => (weeks ? { ...r, weeks } : r));
			return { ...result.data, automatic: true, rules, overrides: manual?.overrides ?? {} };
		},
	};
}
