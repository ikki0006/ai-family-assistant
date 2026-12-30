import { formatJst } from "../../core/jst";
import { type Preferences, type Slot, dayStart, quiet, slots } from "./schedule";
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
	rain: { at: number; chance: number }[];
	temperatures: { at: number; c: number }[];
};
export function weatherScope(p: Preferences) {
	return p.weather && p.weather !== "off" ? `${p.weather}/${p.version}` : undefined;
}
export function cycle(at: number) {
	const start = dayStart(formatJst(at).slice(0, 10));
	const h = (at - start) / hour;
	return start + (h >= 17 ? 17 : h >= 11 ? 11 : h >= 5 ? 5 : -7) * hour;
}
export function usableSlot(p: Preferences, slot: Slot, now: number) {
	if ([0, 6].includes(new Date(slot.day).getUTCDay())) return false;
	if (slot.kind === "evening" || quiet(p, now)) return false;
	if (slot.kind === "morning") return true;
	const time = formatJst(now).slice(11);
	return time >= "07:00" && time < "20:00" && (p.morning ? time > p.morningAt : time >= "11:00");
}
export function weatherOpportunity(
	p: Preferences,
	tick: number,
	available?: (slot: Slot, at: number) => boolean,
) {
	const scope = weatherScope(p);
	if (!scope) return;
	for (let minutes = 30; minutes >= 5; minutes -= 5) {
		const at = tick + minutes * 60000;
		const target = slots(p, at).find((slot) => slot.kind !== "evening");
		if (!target || !usableSlot(p, target, at)) continue;
		if (available && !available(target, at)) continue;
		if (cycle(tick) !== cycle(at)) continue;
		const issued = cycle(tick);
		return { scope, retryUnpublished: true, window: String(issued), until: issued + 12 * hour };
	}
}
export type WeatherAdvice = {
	kind: "weather";
	message: string;
	key: string;
	until: number;
	issued: number;
	budget?: never;
};
export function weatherAdvice(
	p: Preferences,
	slot: Slot,
	now: number,
	forecast: Forecast,
): WeatherAdvice | undefined {
	if (!p.weather || p.weather === "off" || !usableSlot(p, slot, now)) return;
	const start = dayStart(slot.day);
	const h = (now - start) / hour;
	if (h < 0 || h >= 20 || forecast.issued > now || forecast.issued < cycle(now)) return;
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
			r.at + 6 * hour > now + 30 * 60000 &&
			r.chance >= 50,
	);
	if (rain) {
		const from = (rain.at - start) / hour;
		return advice(
			"umbrella",
			Math.min(start + 20 * hour, rain.at + 5.5 * hour),
			`${name}は${from}〜${from + 6}時の降水確率が${rain.chance}%です。外に出るなら折りたたみ傘を持っていくと安心です。`,
		);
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
