import { eventTime } from "./event-time";
import { type Reminder, formatJst, nextOccurrence } from "./recurrence";
// Whole JST calendar days, including both endpoints. A period never repeats by itself.
export type Period = { from: string; through: string };
export type Pause = Period & { target: string; label: string };
export function validDay(day: unknown): day is string {
	return (
		typeof day === "string" &&
		/^\d{4}-\d\d-\d\d$/u.test(day) &&
		Number.isFinite(Date.parse(day)) &&
		new Date(day).toISOString().startsWith(day)
	);
}
export function validPeriod(value: unknown): value is Period {
	if (!value || typeof value !== "object" || !("from" in value) || !("through" in value))
		return false;
	return validDay(value.from) && validDay(value.through) && value.from <= value.through;
}
export function covers(period: Period | undefined, day: string) {
	return !!period && period.from <= day && day <= period.through;
}
function matchingPause(periods: Pause[], r: Reminder) {
	const day = formatJst(eventTime(r) ?? r.next_at).slice(0, 10);
	return periods.find(
		(p) => p.target === `reminder/${r.id}` && p.label === r.title && covers(p, day),
	);
}
export function shiftDay(day: string, by: number) {
	return new Date(Date.parse(day) + by * 86400000).toISOString().slice(0, 10);
}
export function daysIn(period: Period) {
	const days = [];
	for (let d = period.from; d <= period.through; d = shiftDay(d, 1)) days.push(d);
	return days;
}

export function onBreak(r: Reminder, periods: Pause[]) {
	return r.kind !== "once" && !!matchingPause(periods, r);
}
// Project a visible occurrence only. Preserve the stored anchor, version and pending delivery key.
export function nextVisible(r: Reminder, periods: Pause[]) {
	if (r.status !== "active" || r.kind === "once") return r;
	let item = r;
	for (let i = 0; i < periods.length; i++) {
		const at = eventTime(item) ?? item.next_at;
		const period = matchingPause(periods, item);
		if (!period) break;
		const end = Date.parse(`${period.through}T00:00:00+09:00`) + 86400000 - 1 - (at - item.next_at);
		const next = nextOccurrence({ ...item, at: item.anchor_at }, end);
		if (next === null || next <= item.next_at) break;
		item = { ...item, next_at: next };
	}
	return item;
}
