import type { Selection, Suggestion } from "../application/proactive/priority";
import { type Preferences, type Slot, quiet } from "../domain/proactive/schedule";
import type { FamilyDeliveries } from "../infrastructure/memory/delivery-log";
import { fingerprint } from "../infrastructure/privacy/fingerprint";
import { assetBriefing } from "./assets";
import type { Bindings } from "./create-app";
type Context = {
	db: D1Database;
	env: Bindings;
	group: string;
	tick: number;
	log: FamilyDeliveries;
};
export function monthlyAssetNote(
	env: Bindings,
	slot: Slot,
	p: Preferences,
	tick: number,
	report = "",
) {
	const summary = report ? `\n\n${report}` : "";
	if (
		!p.assetReminder ||
		slot.kind !== "morning" ||
		!(slot.day.endsWith("-01") || (slot.day.endsWith("-25") && report)) ||
		quiet(p, tick)
	)
		return summary;
	if (!env.WEB_ACCESS_AUD || !env.WEB_ACCESS_TEAM || !env.WEB_ACCESS_EMAILS) return summary;
	const resource = env.MCP_RESOURCE;
	if (!resource || !/^https:\/\/[a-z0-9.-]+\/mcp$/.test(resource)) return summary;
	return `${summary || "\n\n資産画面で積み立てや先月の支出を振り返りませんか？"}\n${new URL(resource).origin}/app/?view=assets`;
}
async function needsReview(log: FamilyDeliveries, monday: string | undefined, tick: number) {
	if (!monday || monday.slice(8) <= "15") return false;
	const month = monday.slice(0, 7);
	return (
		!log.hadMorning(`${month}-15`) &&
		log.eligible(await fingerprint(`weekly/review/${month}`), tick)
	);
}
export async function prepareFinance(ctx: Context, p: Preferences, slot: Slot, result: Selection) {
	const { db, env, group, tick, log } = ctx;
	const morning = slot.kind === "morning" && !quiet(p, tick);
	const day =
		morning && (/-(01|15)$/.test(slot.day) || (p.assetReminder && slot.day.endsWith("-25")))
			? slot.day
			: undefined;
	const fallback = !["failed", "unavailable", "selected", "calendarMissing"].includes(
		result.decision,
	);
	const monday = morning && fallback && new Date(slot.day).getUTCDay() === 1 ? slot.day : undefined;
	const catchUp = await needsReview(log, monday, tick);
	const source = assetBriefing(db, group);
	const read = () =>
		source
			.notes(day, !!result.choice?.budget, monday, catchUp)
			.catch((): Awaited<ReturnType<typeof source.notes>> => ({ report: "", budget: "" }));
	const notes = await read();
	const suggestion = notes.suggestion;
	const key = suggestion ? await fingerprint(`weekly/${suggestion.key}`) : undefined;
	function candidate(now: number) {
		if (!key || log.recentSuggestion(now) || !log.eligible(key, now)) return;
		if (suggestion?.key.startsWith("goal/") && log.reportedGoal(slot.day)) return;
		return key;
	}
	const selected = candidate(tick);
	const decision: Selection["decision"] = selected
		? "selected"
		: key
			? "suppressed"
			: result.decision;
	let confirmed = false;
	const permitted = () => confirmed && !quiet(p, Date.now());
	return {
		decision,
		budget: notes.budget,
		async confirm() {
			const fresh = await read();
			confirmed =
				fresh.revision === notes.revision &&
				fresh.report === notes.report &&
				fresh.budget === notes.budget &&
				fresh.suggestion?.key === suggestion?.key &&
				fresh.suggestion?.message === suggestion?.message;
		},
		allows: (item: Suggestion) => !item.budget || (permitted() && !!notes.budget),
		candidate: () => (permitted() && selected ? candidate(Date.now()) : undefined),
		suffix(selected: boolean) {
			if (!permitted()) return "";
			if (selected && suggestion) return `\n\n${suggestion.message}`;
			return monthlyAssetNote(env, slot, p, tick, notes.report);
		},
		reported: () => permitted() && notes.goalReported,
	};
}
