export type Status = "active" | "paused" | "done";
export interface Reminder {
	title: string;
	status: Status;
	notificationAt: number;
	eventAt: number | null;
	recurrence: string;
	recurring: boolean;
}

const date = new Intl.DateTimeFormat("ja-JP", {
	timeZone: "Asia/Tokyo",
	month: "numeric",
	day: "numeric",
	weekday: "short",
});
const time = new Intl.DateTimeFormat("ja-JP", {
	timeZone: "Asia/Tokyo",
	hour: "2-digit",
	minute: "2-digit",
	hourCycle: "h23",
});
export function clock(at: number) {
	return time.format(at);
}
function day(at: number) {
	return new Date(at + 9 * 3600000).toISOString().slice(0, 10);
}
export function calendar(at: number, now: number) {
	const key = day(at);
	const label = key === day(now) ? "今日" : key === day(now + 86400000) ? "明日" : "";
	const year = key.slice(0, 4);
	const prefix = year === day(now).slice(0, 4) ? "" : `${year}年`;
	return { key, label, date: prefix + date.format(at) };
}
export function startText(r: Reminder) {
	if (r.eventAt === null) return null;
	const same = day(r.eventAt) === day(r.notificationAt);
	return `${same ? "" : `${calendar(r.eventAt, r.notificationAt).date} `}${clock(r.eventAt)} 開始`;
}
