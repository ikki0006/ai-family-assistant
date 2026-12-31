import { nextBriefing } from "../../../shared/briefings";
import { homeWeather, manualArea, region } from "../../domain/proactive/home";
import type { Preferences } from "../../domain/proactive/schedule";
import { zones } from "../../domain/proactive/weather";
import { confirmChange } from "../agent/approval-policy";
import type { BriefingSettings, SettingsPatch } from "../ports/briefings";
function mergeSettings(p: Preferences, patch: Partial<Preferences>) {
	const next = { ...p, ...patch, locationVersion: p.locationVersion };
	updateArea(next, p, patch);
	if (next.station !== p.station && patch.walkMinutes === undefined) next.walkMinutes = null;
	if (patch.weather && patch.weatherLinked === undefined) next.weatherLinked = false;
	if (next.weatherLinked) next.weather = homeWeather(next.municipality);
	if (!validHome(next)) return;
	if (next.morning && next.evening && next.morningAt === next.eveningAt) return;
	return next;
}
function validHome(p: Preferences) {
	return !(((p.district || p.weatherLinked) && !p.municipality) || (p.walkMinutes && !p.station));
}
function homeSummary(p: Preferences) {
	return [
		p.municipality ? `拠点　${p.municipality}${p.district ?? ""}` : "",
		p.station
			? `最寄り　${p.station}（${p.walkMinutes ? `徒歩${p.walkMinutes}分` : "徒歩時間なし"}）`
			: "",
		p.weatherLinked ? "天気は拠点に連動（未対応地域はオフ）" : "",
		!manualArea(p) ? "以前の収集表は使いません。" : "",
	]
		.filter(Boolean)
		.join("\n");
}
export async function changeSettings(
	repo: BriefingSettings,
	version: number,
	patch: Partial<Preferences>,
) {
	const current = await repo.load();
	if (current.version !== version) return;
	const next = mergeSettings(current, patch);
	if (next && (await repo.save(next))) return next;
}
export function proposeSettings(p: Preferences, source: string, patch: SettingsPatch) {
	const next = mergeSettings(p, patch);
	if (!next)
		return {
			answer: "朝夜の時刻を分け、地区には市区町村、徒歩分数には最寄り駅も指定してください。",
			question: true,
		};
	const levels = { quiet: "控えめ", standard: "標準", active: "積極的" };
	const weather = next.weather && next.weather !== "off" ? zones[next.weather][3] : "オフ";
	const summary = [
		`朝 ${next.morningAt}（${next.morning ? "オン" : "オフ"}）／夜 ${next.eveningAt}（${next.evening ? "オン" : "オフ"}）`,
		`天気　${weather}　積極性　${levels[next.level]}`,
		Object.keys(patch).some((k) =>
			["municipality", "district", "station", "walkMinutes", "weatherLinked"].includes(k),
		)
			? homeSummary(next)
			: "",
		nextBriefing(next, Date.now()),
	]
		.filter(Boolean)
		.join("\n");
	return confirmChange(`家族の声かけ設定を変更しますか？\n${summary}`, {
		type: "preferences",
		source,
		patch,
		version: p.version,
	});
}

function updateArea(next: Preferences, p: Preferences, patch: Partial<Preferences>) {
	if (patch.municipality) next.municipality = region(patch.municipality);
	if (patch.district) next.district = patch.district.normalize("NFKC");
	const cityChanged = sameCity(next, p) === false;
	if (cityChanged && patch.district === undefined) next.district = "";
	if (cityChanged || (next.district || "") !== (p.district || "")) {
		next.locationVersion = (p.locationVersion ?? 0) + 1;
		if (p.municipality && patch.walkMinutes === undefined) next.walkMinutes = null;
		if (p.municipality && cityChanged && patch.station === undefined) next.station = "";
	}
}
function sameCity(a: Preferences, b: Preferences) {
	return (a.municipality ?? "") === (b.municipality ?? "");
}
