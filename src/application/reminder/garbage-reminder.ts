import { formatJst } from "../../core/jst";
import type {
	CollectionMove,
	GarbageSchedule,
	GarbageScheduleStore,
	ReminderLedger,
} from "../ports/garbage-schedule";

import { covers, daysIn } from "../../domain/reminders/period";
import { holidayUrl, regularLabels, reviewWindow, season } from "./collection-check";
const DAY = 86_400_000;

export const CALENDAR_URL = "https://www.city.nerima.tokyo.jp/kurashi/gomi/wakekata/ichiran/";

// The target is a JST calendar date represented by its UTC components.
export function collectionOn(schedule: GarbageSchedule, target: Date) {
	const date = target.toISOString().slice(0, 10);
	if (date < schedule.validFrom || date > schedule.validThrough) return null;
	const override = schedule.overrides[date];
	if (override === undefined && schedule.pauses?.some((p) => covers(p, date)))
		return { labels: [], unconfirmed: false };
	if (override !== undefined) return { labels: [...new Set(override)], unconfirmed: false };
	const specialPeriod = covers(reviewWindow(season(date)), date);
	if (specialPeriod && !schedule.moves?.some((m) => season(m.from) === season(date)))
		return { labels: [], unconfirmed: true };
	const moves = schedule.moves?.filter((m) => m.from === date || m.to === date) ?? [];
	const labels = new Set(regularLabels(schedule, target));
	for (const move of moves) {
		if (move.from === date) labels.delete(move.label);
		else labels.add(move.label);
	}
	return {
		labels: [...labels],
		unconfirmed: false,
		...(moves.length ? { moves, source: holidayUrl } : {}),
	};
}
export function describeTransfers(moves: CollectionMove[] = []) {
	return moves
		.map(
			(m) =>
				`${m.label}${m.includes.length ? `（${m.includes.join("・")}を含む）` : ""}は${m.from}から${m.to}に振替。`,
		)
		.join("\n");
}

export function collectionNotice(schedule: GarbageSchedule, date: string, evening: boolean) {
	const target = new Date(date);
	const collection = collectionOn(schedule, target);
	if (!collection) return null;
	const title = `${evening ? "明日" : "今日"}（${target.getUTCMonth() + 1}/${target.getUTCDate()}）のごみ・資源`;
	const key = `garbage:${date}:${evening ? "evening" : "morning"}`;
	const closure = schedule.closure;
	if (closure && covers(closure, date)) {
		if (collection.labels.length)
			return {
				key,
				text: `${title}\n家族の個別設定　${collection.labels.join("・")}（区の公式日程は休止）\n${holidayUrl}`,
			};
		const conflict = daysIn(closure)
			.filter((d) => d >= schedule.validFrom && d <= schedule.validThrough)
			.flatMap((d) =>
				schedule.overrides[d]?.length
					? [`${d} ${schedule.overrides[d]?.join("・").slice(0, 240)}`]
					: [],
			);
		return {
			key: `garbage:${closure.from}:closed`,
			text: `練馬区の公式日程を確認しました。${closure.from}〜${closure.through}は資源回収・ごみ収集がお休みです。${conflict.length ? `家族の個別設定を優先して残していますが、公式案内と異なります。出す前に確認してください。\n${conflict.join("\n")}` : ""}\n${holidayUrl}`,
		};
	}
	if (collection.unconfirmed) {
		return {
			key: `garbage:${reviewWindow(season(date)).from}:unknown`,
			text: `${title}\n年末年始の特別日程は未確認です。通常の曜日から推測せず、公式発表を再確認します。\n${holidayUrl}`,
		};
	}
	const { labels } = collection;
	const transfers = evening ? describeTransfers(collection.moves) : "";
	if (transfers)
		return {
			key,
			text: [title, ...labels.map((label) => `・${label}`), transfers, holidayUrl].join("\n"),
		};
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
		if (
			entry &&
			(entry.labels.length || entry.moves?.length || entry.unconfirmed || schedule.overrides[date])
		) {
			days.push({ date, ...entry });
		}
	}
	return { today, days };
}
