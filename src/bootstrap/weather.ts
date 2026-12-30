import { due, evidence, refresh } from "../application/proactive/refresh";
import { type Preferences, type Slot, fresh } from "../domain/proactive/schedule";
import {
	cycle as currentCycle,
	usableSlot,
	weatherAdvice,
	weatherOpportunity,
	weatherScope,
} from "../domain/proactive/weather";
import { briefingSettings } from "../infrastructure/persistence/d1/briefings";
import { publicChecks, recordCheck } from "../infrastructure/persistence/d1/public-checks";
import { forecastSchema, readWeather } from "../infrastructure/public/weather";
import type { Bindings } from "./create-app";

export async function scheduleWeather(
	db: D1Database,
	queue: Queue,
	groupId: string,
	tick: number,
	p: Preferences,
	available: (slot: Slot, at: number) => boolean,
) {
	const op = weatherOpportunity(p, tick, available);
	if (op && due(await publicChecks(db, groupId, "weather").load(), op, tick))
		await queue.send({ type: "weather-check", groupId, tick });
}
export async function refreshWeather(env: Bindings, group: string, tick: number) {
	if (!env.DB || !fresh(tick, Date.now()) || group !== env.LINE_ALLOWED_GROUP_ID?.trim()) return;
	const settings = briefingSettings(env.DB, group);
	const p = await settings.load();
	const zone = p.weather;
	const op = weatherOpportunity(p, tick);
	if (!op || !zone || zone === "off") return;
	await refresh(
		publicChecks(env.DB, group, "weather"),
		op,
		async () => {
			const value = await readWeather(zone);
			if (value.issued > Date.now()) throw Error("Invalid forecast timestamp");
			if (value.issued < Number(op.window) || (!value.rain.length && !value.temperatures.length))
				return null;
			return { value, expires: value.issued + 13 * 3600000 };
		},
		async () => weatherScope(await settings.load()) === op.scope,
	);
}
export async function weatherFor(
	db: D1Database,
	group: string,
	p: Preferences,
	slot: Slot,
	now: number,
	countUse = false,
) {
	const scope = weatherScope(p);
	if (!scope || !usableSlot(p, slot, now)) return;
	const saved = evidence(await publicChecks(db, group, "weather").load(), scope, now);
	const forecast = forecastSchema.safeParse(saved?.value);
	if (!forecast.success) return;
	if (countUse && saved && forecast.data.issued <= now && forecast.data.issued >= currentCycle(now))
		await recordCheck(db, group, "weather", `use/${slot.key}`, "reused", now);
	return weatherAdvice(p, slot, now, forecast.data);
}
