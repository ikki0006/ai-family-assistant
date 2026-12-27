import { type Reminder, formatJst } from "./recurrence";

// A recurring reminder keeps the original lead time even across calendar boundaries.
export function eventTime(r: Reminder) {
	return r.event_at == null ? null : r.next_at + (r.event_at - r.anchor_at);
}
export function eventDetails(r: Reminder) {
	const at = eventTime(r);
	return at === null ? "" : `\n開始: ${formatJst(at)}（日本時間）`;
}

export function eventLabel(at: number, now: number) {
	const date = formatJst(at);
	const day = date.slice(0, 10);
	const today = formatJst(now).slice(0, 10);
	const tomorrow = formatJst(now + 86400000).slice(0, 10);
	const label = day === today ? "今日" : day === tomorrow ? "明日" : `${day} `;
	const minute = date.slice(14, 16);
	return `${label}${Number(date.slice(11, 13))}時${minute === "00" ? "" : `${minute}分`}`;
}

// Resolve relative dates at input. An explicit start always wins over generated prose.
export function normalizeReminderTitle(raw: string, now: number, eventAt?: string) {
	const title = raw.trim();
	const match = /^(今日|明日|明後日)\s*([01]?\d|2[0-3])時(?:([0-5]?\d)分)?(?:から)?の(.+)$/u.exec(
		title,
	);
	if (!match) return eventAt === undefined ? { title } : { title, eventAt };
	const days = ["今日", "明日", "明後日"].indexOf(match[1] ?? "");
	const date = formatJst(now + days * 86400000).slice(0, 10);
	const hour = String(match[2]).padStart(2, "0");
	const minute = (match[3] ?? "00").padStart(2, "0");
	return {
		title: match[4]?.trim() || title,
		eventAt: eventAt ?? `${date}T${hour}:${minute}:00+09:00`,
	};
}
