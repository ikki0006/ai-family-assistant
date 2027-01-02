import { due, evidence, refresh } from "../application/proactive/refresh";
import { formatJst } from "../core/jst";
import { type Preferences, type Slot, fresh, weatherSlot } from "../domain/proactive/schedule";
import type { Zone } from "../domain/proactive/weather";
import {
	currentForecast,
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
	resume = false,
) {
	const op = weatherOpportunity(p, tick, available);
	if (!op || !due(await publicChecks(db, groupId, "weather").load(), op, tick)) return false;
	const after = resume && tick - Number(op.window) < 60000;
	await queue.send({ type: "weather-check", groupId, tick, ...(after ? { resume: true } : {}) });
	return after;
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
export async function weatherFor(...args: Parameters<typeof assessWeather>) {
	return (await assessWeather(...args)).advice;
}
type WeatherResult = {
	trace?: import("../domain/proactive/schedule").WeatherTrace;
	advice?: import("../domain/proactive/weather").WeatherAdvice | undefined;
};
function savedForecast(state: Parameters<typeof evidence>[0], scope: Zone, now: number) {
	const saved = evidence(state, scope, now);
	const parsed = forecastSchema.safeParse(saved?.value);
	if (parsed.success && currentForecast(parsed.data, now))
		return { data: parsed.data, revision: saved?.revision };
}
export async function assessWeather(
	db: D1Database,
	group: string,
	p: Preferences,
	slot: Slot,
	now: number,
	countUse = false,
): Promise<WeatherResult> {
	const scope = weatherScope(p);
	if (!scope || slot.kind === "evening") return {};
	if (!weatherSlot(p, slot, now)) return { trace: { revision: null, reason: "quiet" } };
	const state = await publicChecks(db, group, "weather").load();
	if (!state || state.scope !== scope) return { trace: { revision: null, reason: "missing" } };
	const revision = state.revision;
	const forecast = savedForecast(state, scope, now);
	if (!forecast)
		return { trace: { revision, reason: state.status === "ready" ? "expired" : state.status } };
	if (countUse) await recordCheck(db, group, "weather", `use/${slot.key}`, "reused", now);
	const advice = weatherAdvice(p, slot, now, forecast.data);
	return {
		trace: {
			revision: forecast.revision ?? (state.status === "ready" ? revision : null),
			reason: advice ? "selected" : "clear",
		},
		advice,
	};
}

// The same prefectural feed serves scheduled checks and conversational reads.
// A conversation never supplies an address, arbitrary search text or station.
export async function forecastSource(zone: Zone, db: D1Database | undefined, group: string) {
	const state = db
		? await publicChecks(db, group, "weather")
				.load()
				.catch(() => null)
		: null;
	const now = Date.now();
	const saved = savedForecast(state, zone, now);
	if (saved && db)
		await recordCheck(db, group, "weather", `request/${Math.floor(now / 3600000)}`, "reused", now);
	const data = saved?.data ?? (await readWeather(zone));
	if (!currentForecast(data, Date.now())) throw Error("Outdated forecast");
	const rows = [
		...data.rain.map((r) => {
			const until = r.end && r.end > r.at ? `${formatJst(r.end)}まで` : "6時間";
			return `${formatJst(r.at)}から${until}の降水確率（雨や雪）${r.chance}%`;
		}),
		...data.temperatures
			.filter((t) => formatJst(t.at).endsWith(" 09:00"))
			.map((t) => `${formatJst(t.at).slice(0, 10)}の代表地点の予想最高気温${t.c}℃`),
	];
	if (!rows.length) return [];
	return [
		{
			title: "気象庁 府県天気予報",
			url: "https://www.jma.go.jp/bosai/forecast/",
			content: [`${formatJst(data.issued)}発表（日本時間）`, ...rows].join("\n"),
		},
	];
}
