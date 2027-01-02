import { formatJst } from "../../core/jst";
import type {
	GarbageSchedule,
	GarbageScheduleStore,
	ReminderLedger,
} from "../ports/garbage-schedule";

import { covers } from "../../domain/reminders/period";
const DAY = 86_400_000;

export const CALENDAR_URL = "https://www.city.nerima.tokyo.jp/kurashi/gomi/wakekata/ichiran/";

// The target is a JST calendar date represented by its UTC components.
export function collectionOn(schedule: GarbageSchedule, target: Date) {
	const date = target.toISOString().slice(0, 10);
	if (date < schedule.validFrom || date > schedule.validThrough) return null;
	const override = schedule.overrides[date];
	if (override !== undefined) return { labels: [...new Set(override)] };
	if (schedule.pauses?.some((p) => covers(p, date))) return { labels: [] };
	const week = Math.ceil(target.getUTCDate() / 7);
	const labels = schedule.rules
		.filter(
			(rule) => rule.weekday === target.getUTCDay() && (!rule.weeks || rule.weeks.includes(week)),
		)
		.map((rule) => rule.label);
	return { labels: [...new Set(labels)] };
}

export function collectionNotice(schedule: GarbageSchedule, date: string, evening: boolean) {
	const target = new Date(date);
	const collection = collectionOn(schedule, target);
	if (!collection) return null;
	const title = `${evening ? "明日" : "今日"}（${target.getUTCMonth() + 1}/${target.getUTCDate()}）のごみ・資源`;
	const key = `garbage:${date}:${evening ? "evening" : "morning"}`;
	const { labels } = collection;
	if (labels.length === 0) return null;
	return {
		key,
		text: `${title}\n${labels.map((label) => `・${label}`).join("\n")}\n${evening ? "今夜は準備の確認を。出すのは収集日の朝です。" : "出し忘れがないか確認してください。"}`,
	};
}

export async function pendingCollections(
	store: GarbageScheduleStore,
	ledger: Pick<ReminderLedger, "wasSent">,
	group: string,
	day: string,
	evening: boolean,
) {
	const schedule = await store.load();
	if (!schedule) return [];
	const notice = collectionNotice(schedule, day, evening);
	const notes = notice ? [notice] : [];
	const remaining = (Date.parse(schedule.validThrough) - Date.parse(day)) / DAY;
	if (!schedule.automatic && remaining >= 0 && remaining < 30)
		notes.push({
			key: `garbage:${schedule.validThrough}:expiry`,
			text: `ごみ収集の登録日程は${schedule.validThrough}までです。次の年度の曜日は地区によって異なるので、地区を確認して更新してください。\n${CALENDAR_URL}`,
		});
	const pending = [];
	for (const note of notes) {
		const key = `${group}:${note.key}`;
		if (!(await ledger.wasSent(key))) pending.push({ ...note, key });
	}
	return pending;
}
export function collectionDays(schedule: GarbageSchedule, now: number) {
	const today = formatJst(now).slice(0, 10);
	const start = Date.parse(today);
	const days = [];
	for (let i = 0; i < 14; i++) {
		const target = new Date(start + i * 86400000);
		const entry = collectionOn(schedule, target);
		const date = target.toISOString().slice(0, 10);
		if (entry && (entry.labels.length || schedule.overrides[date])) {
			days.push({ date, ...entry });
		}
	}
	return { today, days };
}
