import { nextBriefing } from "../../../shared/briefings";
import type { Preferences } from "../../domain/proactive/schedule";
import { zones } from "../../domain/proactive/weather";
import { confirmChange } from "../agent/approval-policy";
import type { BriefingSettings, SettingsPatch } from "../ports/briefings";
function mergeSettings(p: Preferences, patch: Partial<Preferences>) {
	const next = { ...p, ...patch };
	if (next.morning && next.evening && next.morningAt === next.eveningAt) return;
	return next;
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
	if (!next) return { answer: "朝と夜は別の時刻を指定してください。", question: true };
	const levels = { quiet: "控えめ", standard: "標準", active: "積極的" };
	const weather = next.weather && next.weather !== "off" ? zones[next.weather][3] : "オフ";
	const summary = [
		`朝 ${next.morningAt}（${next.morning ? "オン" : "オフ"}）／夜 ${next.eveningAt}（${next.evening ? "オン" : "オフ"}）`,
		`天気　${weather}　積極性　${levels[next.level]}`,
		nextBriefing(next, Date.now()),
	].join("\n");
	return confirmChange(`家族の声かけ設定を変更しますか？\n${summary}`, {
		type: "preferences",
		source,
		patch,
		version: p.version,
	});
}
