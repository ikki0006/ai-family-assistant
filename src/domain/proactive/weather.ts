import { formatJst } from "../../core/jst";
import { type Preferences, type Slot, dayStart, slots, weatherSlot } from "./schedule";
const hour = 3600000;
export const zones = {
	tokyo: ["130000", "130010", "44132", "東京地方", "東京"],
	saitama: ["110000", "110010", "43241", "埼玉県南部", "さいたま"],
	chiba: ["120000", "120010", "45212", "千葉県北西部", "千葉"],
	yokohama: ["140000", "140010", "46106", "神奈川県東部", "横浜"],
} as const;
export type Zone = keyof typeof zones;
export type Forecast = {
	issued: number;
	rain: { at: number; chance: number; end?: number | undefined }[];
	temperatures: { at: number; c: number }[];
};
export function weatherScope(p: Preferences) {
	return p.weather && p.weather !== "off" ? p.weather : undefined;
}
function cycle(at: number) {
	const start = dayStart(formatJst(at).slice(0, 10));
	const h = (at - start) / hour;
	return start + (h >= 17 ? 17 : h >= 11 ? 11 : h >= 5 ? 5 : -7) * hour;
}
export function currentForecast(forecast: Forecast, now: number) {
	return forecast.issued <= now && forecast.issued >= cycle(now);
}
export function weatherOpportunity(
	p: Preferences,
	tick: number,
	available?: (slot: Slot, at: number) => boolean,
) {
	const scope = weatherScope(p);
	if (!scope) return;
	for (let minutes = 30; minutes >= 0; minutes -= 5) {
		const at = tick + minutes * 60000;
		const target = slots(p, at).find((slot) => slot.kind !== "evening");
		if (!target || !weatherSlot(p, target, at)) continue;
		// At publication the previous forecast is already stale. Only optional slots may wait.
		if (minutes === 0 && (target.kind !== "extra" || tick - cycle(tick) >= 60000)) continue;
		if (available && !available(target, at)) continue;
		if (cycle(tick) !== cycle(at)) continue;
		const issued = cycle(tick);
		return {
			scope,
			retryUnpublished: true,
			recoveryAfter: 5 * 60000,
			window: String(issued),
			until: issued + 12 * hour,
		};
	}
}
export type WeatherAdvice = {
	kind: "weather";
	message: string;
	key: string;
	until: number;
	issued: number;
	budget?: never;
	rainAt?: number;
	rainUntil?: number;
};
export function weatherAdvice(
	p: Preferences,
	slot: Slot,
	now: number,
	forecast: Forecast,
): WeatherAdvice | undefined {
	if (!p.weather || p.weather === "off" || !weatherSlot(p, slot, now)) return;
	const start = dayStart(slot.day);
	const h = (now - start) / hour;
	if (h < 0 || h >= 20 || !currentForecast(forecast, now)) return;
	const [, , , name, city] = zones[p.weather];
	const advice = (action: string, until: number, body: string): WeatherAdvice => ({
		kind: "weather",
		key: `weather/${slot.day}/${p.weather}/${action}`,
		issued: forecast.issued,
		until,
		message: `${body}\n気象庁の予報（${formatJst(forecast.issued).slice(5)}発表）をもとに作成\nhttps://www.jma.go.jp/bosai/forecast/`,
	});
	const rain = forecast.rain.find(
		(r) =>
			r.at >= start + 6 * hour &&
			r.at < start + 24 * hour &&
			(r.end ?? r.at + 6 * hour) > Math.max(r.at, now + 30 * 60000) &&
			(r.end ?? r.at + 6 * hour) <= start + 24 * hour &&
			r.chance >= 50,
	);
	if (rain) {
		const from = (rain.at - start) / hour;
		const end = rain.end ?? rain.at + 6 * hour;
		return {
			rainAt: rain.at,
			rainUntil: end,
			...advice(
				"umbrella",
				Math.min(start + 20 * hour, end - 30 * 60000),
				`${name}は${from}〜${(end - start) / hour}時の降水確率が${rain.chance}%です。外に出るなら折りたたみ傘を持っていくと安心です。`,
			),
		};
	}
	const high = forecast.temperatures.find((t) => t.at === start + 9 * hour)?.c;
	if (h >= 11 || high === undefined) return;
	if (high >= 32)
		return advice(
			"heat",
			start + 11 * hour,
			`${city}の予想最高気温は${high}℃です。外出前に飲み物を用意して、日中の移動は短めにしましょう。`,
		);
	if (high <= 7)
		return advice(
			"cold",
			start + 11 * hour,
			`${city}は最高でも${high}℃の予報です。今日は暖かい上着で出かけてくださいね。`,
		);
}
