import { formatJst } from "../reminders/recurrence";

export interface Preferences {
	version: number;
	municipality?: string | undefined;
	district?: string | undefined;
	station?: string | undefined;
	walkMinutes?: number | null | undefined;
	weatherLinked?: boolean | undefined;
	locationVersion?: number | undefined;
	autoImprove?: boolean | undefined;
	assetReminder: boolean;
	weather?: "off" | "tokyo" | "saitama" | "chiba" | "yokohama" | undefined;
	morning: boolean;
	morningAt: string;
	evening: boolean;
	eveningAt: string;
	conversations: boolean;
	preparation: boolean;
	level: "quiet" | "standard" | "active";
	limit: number;
	quietFrom: string;
	quietTo: string;
}
export const defaults: Preferences = {
	version: 0,
	autoImprove: true,
	assetReminder: false,
	morning: true,
	morningAt: "08:00",
	evening: false,
	eveningAt: "21:00",
	conversations: true,
	preparation: true,
	level: "standard",
	limit: 2,
	quietFrom: "22:00",
	quietTo: "08:00",
};
export type Slot = { key: string; day: string; kind: "morning" | "evening" | "extra" };
export function quiet(p: Preferences, at: number) {
	const time = formatJst(at).slice(11);
	return p.quietFrom > p.quietTo
		? time >= p.quietFrom || time < p.quietTo
		: time >= p.quietFrom && time < p.quietTo;
}
export function dayStart(day: string) {
	return Date.parse(`${day}T00:00:00+09:00`);
}
export function weatherSlot(p: Preferences, slot: Slot, now: number) {
	if ([0, 6].includes(new Date(slot.day).getUTCDay())) return false;
	if (slot.kind === "evening" || quiet(p, now)) return false;
	if (slot.kind === "morning") return formatJst(now).slice(11) < "20:00";
	const time = formatJst(now).slice(11);
	return time >= "07:00" && time < "20:00" && (p.morning ? time > p.morningAt : time >= "11:00");
}
export function suggestionsEnabled(p: Preferences) {
	return p.preparation || p.conversations || Boolean(p.weather && p.weather !== "off");
}
export function slots(p: Preferences, tick: number): Slot[] {
	const stamp = formatJst(tick);
	const day = stamp.slice(0, 10);
	const due: Slot[] = [];
	for (const kind of ["morning", "evening"] as const) {
		if (!p[kind]) continue;
		const date = `${day}T${kind === "morning" ? p.morningAt : p.eveningAt}:00+09:00`;
		const elapsed = tick - Date.parse(date);
		if (elapsed >= 0 && elapsed < 10 * 60000) due.push({ day, kind, key: `${day}/${kind}` });
	}
	if (due.length || !canSuggest(p, tick) || !suggestionsEnabled(p)) return due;
	const cadence = p.level === "active" ? 30 : 60;
	const extra: Slot = { day, kind: "extra", key: `${stamp}/extra` };
	if (
		Math.floor((tick - dayStart(day)) / 60000) % cadence === 0 &&
		(p.conversations || p.preparation || weatherSlot(p, extra, tick))
	)
		due.push(extra);
	return due;
}
export function canSuggest(p: Preferences, now: number) {
	return p.level !== "quiet" && p.limit > 0 && !quiet(p, now);
}
export function fresh(tick: number, now: number) {
	return (
		Number.isSafeInteger(tick) &&
		tick > 0 &&
		tick <= now &&
		now - tick < 10 * 60000 &&
		formatJst(tick).slice(0, 10) === formatJst(now).slice(0, 10)
	);
}

export type Reaction = "helpful" | "later" | "dismiss";
export const reactions = [
	{ label: "役立った", value: "helpful", reply: "ありがとう！ 今後の参考にします。" },
	{ label: "あとで", value: "later", reply: "1時間後から、まだ必要そうなら改めて声をかけます。" },
	{ label: "今回は不要", value: "dismiss", reply: "この件の声かけはここまでにします。" },
] as const;
export type ReminderReviewStats = {
	requests: number;
	missed: number;
	silent: number;
	plain: number;
	pending: number;
	uncertain: number;
	confirmations: number;
	helpful: number;
	later: number;
	dismiss: number;
	quoted: number;
	registered: number;
};
export type SecretaryReview = {
	inferenceTurns?: number;
	inferenceCalls?: number;
	retryCalls?: number;
	heavyTurns?: number;
	retriedTurns?: number;
	recoveredTurns?: number;
	statementFailures?: number;
	assetFailures?: number;
	assetAvailable?: number;
	assetLimited?: number;
	assetFollowups?: number;
	contextMisses?: number;
	initiativeMisses?: number;
	assetEmpty?: number;
	publicFailures?: number;
	completed: number;
	verified: number;
	replanned: number;
	incomplete: number;
	insufficient: number;
	malformed: number;
	disallowed: number;
	exhausted: number;
	failed: number;
	dismissed: number;
};
export type CheckCounts = {
	ready: number;
	unpublished: number;
	failed: number;
	stale: number;
	reused: number;
	failureDays: number;
};
export type WeatherTrace = {
	revision: number | null;
	reason:
		| "missing"
		| "failed"
		| "unpublished"
		| "active"
		| "expired"
		| "quiet"
		| "clear"
		| "duplicate"
		| "priority"
		| "selected"
		| "stale"
		| "limited";
};
export type BriefingStats = {
	turns?: Record<
		"observed" | "routing" | "read" | "answer" | "operation" | "delivery" | "incomplete",
		number
	> | null;
	morningTrace?: (WeatherTrace & { at: number; status: string }) | null;
	weatherTrace?: (WeatherTrace & { at: number; status: string }) | null;
	morningFetch?: { at: number; outcome: string } | null;
	weatherFetch?: { at: number; outcome: string } | null;
	checks?: CheckCounts | null;
	total: number;
	plain: number;
	bundled: number;
	rejected: number;
	rejectionDays: number;
	denied: number;
	weatherRejected: number;
	otherRejected: number;
	disabled: number;
	unknownReason: number;

	areas: import("./turn-review").AreaReview[] | null;
	secretary: SecretaryReview | null;
	analysis?: { evaluated: number; missed: number } | null;
	comparison: import("./release-review").ReleaseComparison | null;
	review: ReminderReviewStats | null;
	scheduled: number;
	extra: number;
	proposals: number;
	helpful: number;
	later: number;
	dismiss: number;
	skipped: number;
	empty: number;
	calendarMissing: number;
	filtered: number;
	suppressed: number;
	unavailable: number;
	stale: number;
	matched: number;
	unmatched: number;
	declined: number;
	failed: number;
	uncertain: number;
};
