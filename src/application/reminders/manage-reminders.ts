import { eventDetails, normalizeReminderTitle } from "../../domain/reminders/event-time";
import {
	describeRecurrence,
	formatJst,
	nextOccurrence,
	parseJst,
	validateSchedule,
} from "../../domain/reminders/recurrence";
import type { Recurrence, Reminder, Schedule } from "../../domain/reminders/recurrence";
import { type ToolResult, rejected, success } from "../tools/result";

import type { ReminderRepository } from "../ports/reminder-repository";
export type ReminderAction = Partial<Recurrence> & {
	action: "list" | "create" | "update" | "pause" | "resume" | "delete";
	id?: string;
	version?: number;
	title?: string;
	at?: string;
	eventAt?: string;
};
export function describeReminder(r: Reminder) {
	return `${r.title}［${describeRecurrence(r)}・${r.status === "active" ? "有効" : r.status === "paused" ? "停止中" : "終了"}］\n${r.status === "done" ? "通知済み" : "次回通知"}: ${formatJst(r.next_at)}（日本時間）${eventDetails(r)}`;
}
function previousReminderError(previous: Reminder | null, action: ReminderAction, event: string) {
	if (!previous || previous.status === "deleted")
		return rejected("対象の通知が見つかりません。リマインド一覧で確認してください。", "not_found");
	if (previous.last_event === event)
		return success(`操作は反映済みです。\n${describeReminder(previous)}`);
	if (previous.version !== action.version)
		return rejected("通知の状態が変わりました。一覧を確認してもう一度依頼してください。", "stale");
	return null;
}

type ReminderSchedule = Schedule & { eventAt: number | null };
function resolveEvent(eventAt: string | undefined, previous: Reminder | null, at: number) {
	if (eventAt !== undefined) return parseJst(eventAt);
	if (previous?.event_at == null) return null;
	return previous.kind === "once"
		? previous.event_at
		: at + (previous.event_at - previous.anchor_at);
}
function actionSchedule(
	action: ReminderAction,
	previous: Reminder | null,
	now: number,
): { title: string; schedule: ReminderSchedule } | { error: string } {
	if (!action.title?.trim() || action.title.length > 200 || !action.kind || !action.at)
		return { error: "通知の内容と日時を確認させてください。" };
	const parsed = normalizeReminderTitle(action.title, now, action.eventAt);
	let schedule: ReminderSchedule;
	try {
		const inherited = previous?.kind === action.kind ? previous : null;
		const at = parseJst(action.at);
		schedule = {
			kind: action.kind,
			at,
			eventAt: resolveEvent(parsed.eventAt, previous, at),
			interval: action.interval ?? inherited?.interval ?? 1,
			day: action.day ?? inherited?.day ?? null,
			month: action.month ?? inherited?.month ?? null,
		};
		validateSchedule(schedule);
		if (schedule.eventAt !== null && schedule.eventAt < at)
			return { error: "予定の開始が通知より前です。通知日時と開始日時を確認してください。" };
	} catch {
		return {
			error: "通知日時・繰り返し条件を確認させてください。周期、日付と時刻を指定してください。",
		};
	}
	if (schedule.at <= now || schedule.at > now + 366 * 86400000 * (schedule.interval ?? 1))
		return { error: "通知日時は未来を指定してください（初回は周期の間隔×1年以内）。" };
	return { title: parsed.title, schedule };
}

function sameRequest(r: Reminder, title: string, s: ReminderSchedule) {
	return (
		r.status !== "deleted" &&
		r.title === title &&
		r.anchor_at === s.at &&
		(r.event_at ?? null) === s.eventAt &&
		r.kind === s.kind &&
		(r.interval ?? 1) === s.interval &&
		(r.day ?? null) === s.day &&
		(r.month ?? null) === s.month
	);
}
async function full(repo: ReminderRepository, group: string) {
	return (
		(await repo.list(group)).filter((r) => r.status === "active" || r.status === "paused").length >=
		100
	);
}
export async function createReminder(
	repo: ReminderRepository,
	group: string,
	event: string,
	action: ReminderAction,
	now: number,
) {
	const result = actionSchedule(action, null, now);
	if ("error" in result) return { registered: false, text: result.error };
	const existing = await repo.get(group, event);
	if (!existing && (await full(repo, group)))
		return {
			registered: false,
			code: "limit" as const,
			text: "通知は100件までです。不要な通知を削除してください。",
		};
	const reminder = existing ?? (await repo.create(group, event, result.title, result.schedule));
	if (!sameRequest(reminder, result.title, result.schedule))
		return {
			registered: false,
			code: "conflict" as const,
			text: "同じ操作キーが別の通知に使用されています。最新の一覧を確認してください。",
		};
	return {
		registered: true,
		text: `登録しました。\n${describeReminder(reminder)}\n通知は5分間隔で確認するため、通常0〜5分ほど遅れます。`,
	};
}

async function saveSchedule(
	repo: ReminderRepository,
	group: string,
	event: string,
	action: ReminderAction,
	previous: Reminder | null,
	now: number,
): Promise<ToolResult> {
	const result = actionSchedule(action, previous, now);
	if ("error" in result) return rejected(result.error);
	const { title, schedule } = result;
	if (!previous) return rejected("対象の通知を指定してください。");
	const next = {
		...previous,
		title,
		kind: schedule.kind,
		interval: schedule.interval ?? 1,
		day: schedule.day ?? null,
		month: schedule.month ?? null,
		anchor_at: schedule.at,
		event_at: schedule.eventAt,
		next_at: schedule.at,
	};
	return (await repo.change(group, event, previous, next))
		? success(`変更しました。\n${describeReminder(next)}`)
		: rejected("状態が変わりました。もう一度依頼してください。", "stale");
}

async function changeStatus(
	repo: ReminderRepository,
	group: string,
	event: string,
	action: ReminderAction,
	previous: Reminder,
	now: number,
): Promise<ToolResult> {
	const next = { ...previous };
	if (action.action === "pause") next.status = "paused";
	if (action.action === "delete") {
		next.status = "deleted";
		next.title = "";
		next.event_at = null;
	}
	if (action.action === "resume") {
		const at = nextOccurrence({ ...previous, at: previous.anchor_at }, now);
		if (at === null)
			return rejected("単発の通知日時を過ぎています。新しい日時へ変更してから再開してください。");
		next.next_at = at;
		next.status = "active";
	}
	if (!(await repo.change(group, event, previous, next)))
		return rejected("状態が変わりました。もう一度依頼してください。", "stale");
	return success(
		action.action === "delete"
			? "通知を削除しました。"
			: `${action.action === "pause" ? "停止" : "再開"}しました。\n${describeReminder(next)}`,
	);
}

export function registrationResult(result: Awaited<ReturnType<typeof createReminder>>) {
	return result.registered ? success(result.text) : rejected(result.text, result.code);
}
export async function manageReminders(...args: Parameters<typeof executeReminder>) {
	return (await executeReminder(...args)).text;
}
export async function executeReminder(
	repo: ReminderRepository,
	group: string,
	event: string,
	action: ReminderAction,
	now: number,
): Promise<ToolResult> {
	if (action.action === "list") {
		const rows = await repo.list(group);
		return success(
			rows.length
				? rows.map((r, i) => `${i + 1}. ${describeReminder(r)}`).join("\n\n")
				: "登録されたリマインドはありません。",
		);
	}
	if (action.action === "create")
		return registrationResult(await createReminder(repo, group, event, action, now));
	const previous = action.id ? await repo.get(group, action.id) : null;
	const error = previousReminderError(previous, action, event);
	if (error) return error;
	if (previous?.status === "done" && action.action !== "delete")
		return rejected("終了済みの通知です。新しい通知を登録してください。");
	if (action.action === "update") return saveSchedule(repo, group, event, action, previous, now);
	if (!previous) return rejected("対象の通知を指定してください。");
	return changeStatus(repo, group, event, action, previous, now);
}
