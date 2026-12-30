import { JST, formatJst } from "../../core/jst";
import type {
	GarbageSchedule,
	GarbageScheduleStore,
	ReminderLedger,
} from "../ports/garbage-schedule";
import type { PushSender } from "../ports/push-sender";

import { holidayUrl, holidays, season } from "./collection-check";
const DAY = 86_400_000;
export const REMINDER_HOURS_JST = { evening: 23, morning: 8 } as const;
export const CALENDAR_URL = "https://www.city.nerima.tokyo.jp/kurashi/gomi/wakekata/ichiran/";

// The target is a JST calendar date represented by its UTC components.
export function collectionOn(schedule: GarbageSchedule, target: Date) {
	const date = target.toISOString().slice(0, 10);
	if (date < schedule.validFrom || date > schedule.validThrough) return null;
	const override = schedule.overrides[date];
	const specialPeriod = holidays(season(date)).includes(date);
	if (specialPeriod && override === undefined) return { labels: [], unconfirmed: true };
	const labels =
		override ??
		schedule.rules
			.filter(
				(rule) =>
					rule.weekday === target.getUTCDay() &&
					(!rule.weeks || rule.weeks.includes(Math.ceil(target.getUTCDate() / 7))),
			)
			.map((rule) => rule.label);
	return { labels: [...new Set(labels)], unconfirmed: false };
}

export function collectionTarget(scheduledTime: number) {
	const local = new Date(scheduledTime + JST);
	const hour = local.getUTCHours();
	if (
		local.getUTCMinutes() > 10 ||
		![REMINDER_HOURS_JST.evening, REMINDER_HOURS_JST.morning].some((value) => value === hour)
	)
		return null;
	const evening = hour === REMINDER_HOURS_JST.evening;
	const target = new Date(local.getTime() + (evening ? DAY : 0));
	const date = target.toISOString().slice(0, 10);
	return { date, target, evening };
}
export function planGarbageReminder(schedule: GarbageSchedule, scheduledTime: number) {
	const timing = collectionTarget(scheduledTime);
	if (!timing) return null;
	const { date, target, evening } = timing;
	const collection = collectionOn(schedule, target);
	if (!collection) return null;
	const title = `${evening ? "明日" : "今日"}（${target.getUTCMonth() + 1}/${target.getUTCDate()}）のごみ・資源`;
	const key = `garbage:${date}:${evening ? "evening" : "morning"}`;
	const year = season(date);
	if (schedule.closureYear === year && holidays(year).includes(date)) {
		if (collection.labels.length)
			return {
				key,
				text: `${title}\n家族の個別設定　${collection.labels.join("・")}（区の公式日程は休止）\n${holidayUrl}`,
			};
		const conflict = holidays(year)
			.filter((d) => d >= schedule.validFrom && d <= schedule.validThrough)
			.flatMap((d) =>
				schedule.overrides[d]?.length
					? [`${d} ${schedule.overrides[d]?.join("・").slice(0, 240)}`]
					: [],
			);
		return {
			key: `garbage:${year}-12-31:closed`,
			text: `練馬区の公式日程を確認しました。12月31日〜1月3日は資源回収・ごみ収集がお休みです。${conflict.length ? `家族の個別設定を優先して残していますが、公式案内と異なります。出す前に確認してください。\n${conflict.join("\n")}` : ""}\n${holidayUrl}`,
		};
	}
	if (collection.unconfirmed) {
		return {
			key: `garbage:${year}-12-31:unknown`,
			text: `${title}\n年末年始の特別日程は未確認です。通常の曜日から推測せず、公式発表を再確認します。\n${holidayUrl}`,
		};
	}
	const { labels } = collection;
	if (labels.length === 0) return null;
	return {
		key,
		text: `${title}\n${labels.map((label) => `・${label}`).join("\n")}\n${evening ? "今夜は準備の確認を。出すのは収集日の朝です。" : "出し忘れがないか確認してください。"}`,
	};
}

export async function sendGarbageReminder(
	dependencies: {
		store: GarbageScheduleStore;
		ledger: ReminderLedger;
		sender: PushSender;
		groupId: string;
	},
	scheduledTime: number,
	now: number,
) {
	if (now < scheduledTime || now - scheduledTime > 15 * 60_000) return;
	if (!collectionTarget(scheduledTime)) return;
	const schedule = await dependencies.store.load();
	if (!schedule) throw new Error("Garbage schedule missing");
	const reminder = planGarbageReminder(schedule, scheduledTime);
	if (reminder) {
		const key = `${dependencies.groupId}:${reminder.key}`;
		if (!(await dependencies.ledger.wasSent(key))) {
			// LINE deduplicates concurrent/retried sends via the same retry key.
			await dependencies.sender.push(dependencies.groupId, reminder.text, key);
			await dependencies.ledger.markSent(key, now);
		}
	}
	const local = formatJst(scheduledTime);
	const daysLeft = (Date.parse(schedule.validThrough) - Date.parse(local.slice(0, 10))) / DAY;
	if (local.slice(11, 16) === "08:00" && daysLeft >= 0 && daysLeft < 30) {
		const expiryKey = `${dependencies.groupId}:garbage:${schedule.validThrough}:expiry`;
		if (!(await dependencies.ledger.wasSent(expiryKey))) {
			await dependencies.sender.push(
				dependencies.groupId,
				`ごみ収集の登録日程は${schedule.validThrough}までです。次の年度の曜日は地区によって異なるので、地区を確認して更新してください。\n${CALENDAR_URL}`,
				expiryKey,
			);
			await dependencies.ledger.markSent(expiryKey, now);
		}
	}
}

export function collectionDays(schedule: GarbageSchedule, now: number) {
	const today = formatJst(now).slice(0, 10);
	const start = Date.parse(today);
	const days = [];
	for (let i = 0; i < 14; i++) {
		const target = new Date(start + i * 86400000);
		const entry = collectionOn(schedule, target);
		const date = target.toISOString().slice(0, 10);
		if (entry && (entry.labels.length || entry.unconfirmed || schedule.overrides[date])) {
			days.push({ date, ...entry });
		}
	}
	return { today, days };
}
