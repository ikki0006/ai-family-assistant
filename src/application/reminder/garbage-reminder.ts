import { type GarbageSchedule, collectionOn } from "../../domain/reminders/collection";
import {
	CALENDAR_URL,
	type GarbageScheduleStore,
	type ReminderLedger,
} from "../ports/garbage-schedule";

const DAY = 86_400_000;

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
