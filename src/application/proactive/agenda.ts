import { type Slot, dayStart } from "../../domain/proactive/schedule";
import { eventTime } from "../../domain/reminders/event-time";
import { type Pause, onBreak } from "../../domain/reminders/period";
import { type Reminder, formatJst, nextOccurrence } from "../../domain/reminders/recurrence";
import { type FamilyTask, taskAt } from "../../domain/tasks/task";
import type { FamilyCalendar } from "../ports/family-calendar";
export type DaySource =
	| "list_reminders"
	| "list_tasks"
	| "read_family_calendar"
	| "get_garbage_schedule";
type Item = { time: string; label: string; source: DaySource };
type CalendarPage = Awaited<ReturnType<FamilyCalendar["list"]>>;
export interface Agenda {
	day: string;
	calendar: CalendarPage | null;
	notifications: Reminder[];
	periods?: Pause[];
	collections?: { text: string }[];
	tasks: FamilyTask[];
	now: number;
}
export function agendaDay(slot: Slot) {
	return formatJst(dayStart(slot.day) + (slot.kind === "evening" ? 86400000 : 0)).slice(0, 10);
}
export async function readCalendar(
	calendar: FamilyCalendar | undefined,
	day: string,
	tomorrow = false,
) {
	const end = formatJst(dayStart(day) + (tomorrow ? 2 : 1) * 86400000).slice(0, 10);
	return calendar ? calendar.list(day, end).catch(() => null) : null;
}
function reminders(rows: Reminder[], day: string, periods: Pause[] = []): Item[] {
	const start = dayStart(day);
	return rows.flatMap((r) => {
		if (r.status !== "active") return [];
		const at =
			r.next_at >= start ? r.next_at : nextOccurrence({ ...r, at: r.anchor_at }, start - 1);
		if (at === null || at >= start + 86400000) return [];
		if (onBreak({ ...r, next_at: at }, periods)) return [];
		const event = eventTime({ ...r, next_at: at });
		const note =
			event === null
				? ""
				: `（開始 ${formatJst(event).slice(event >= start && event < start + 86400000 ? 11 : 5)}）`;
		return [
			{
				source: "list_reminders" as const,
				time: formatJst(at).slice(11),
				label: `通知　${r.title}${note}`,
			},
		];
	});
}
function taskItems({ tasks, day, now }: Agenda): Item[] {
	const start = dayStart(day);
	return tasks.flatMap((source) => {
		if (source.status !== "active") return [];
		const task = taskAt(source, start + 86400000 - 1);
		return task.members.flatMap((m) => {
			const due = task.occurrences.filter((o) => o.doneAt === null && o.speaker === m.speaker);
			const times = new Set<string>();
			for (const o of due) {
				if (o.dueAt < start && o.dueAt <= now) times.add("未完了");
				if (formatJst(o.dueAt).startsWith(day)) times.add(formatJst(o.dueAt).slice(11));
			}
			return [...times].map((time) => ({
				source: "list_tasks" as const,
				time,
				label: `タスク　${task.title}（${m.name}）`,
			}));
		});
	});
}
export function renderAgenda(agenda: Agenda, evening: boolean, sources?: DaySource[]) {
	const { calendar, day } = agenda;
	const items: Item[] = (calendar?.events ?? [])
		.filter((e) => e.start.slice(0, 10) <= day)
		.map((e) => ({
			source: "read_family_calendar" as const,
			time: e.allDay ? "終日" : e.start.slice(0, 10) < day ? "継続中" : e.start.slice(11),
			label: e.title,
		}));
	items.push(...reminders(agenda.notifications, day, agenda.periods), ...taskItems(agenda));
	const rank = (v: string) => (v === "未完了" ? "99" : v.includes(":") ? v : "");
	items.sort((a, b) => rank(a.time).localeCompare(rank(b.time)));
	const greeting = evening ? "お疲れさまです。明日" : "おはようございます。今日";
	const lines = [`${greeting}（${day.slice(5).replace("-", "/")}）の予定です。`, ""];
	for (const item of items.slice(0, 12)) {
		sources?.push(item.source);
		lines.push(
			`${item.time}　${Array.from(item.label.replace(/[\r\n\t]+/gu, " "))
				.slice(0, 96)
				.join("")}`,
		);
	}
	if (!items.length) lines.push("表示できる予定・通知・タスクはありません。");
	if (items.length > 12) lines.push(`ほか${items.length - 12}件`);
	if (!calendar) lines.push("共有カレンダーは未設定、または取得できませんでした。");
	else if (calendar.truncated) lines.push("共有カレンダーは一部の予定のみ表示しています。");
	return includeCollections(lines.join("\n"), agenda.collections ?? []);
}
export function includeCollections(base: string, notes: { text: string }[]) {
	return [base, ...notes.map((note) => note.text.slice(0, 840))].join("\n\n");
}
