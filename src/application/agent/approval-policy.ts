import { normalizeReminderTitle } from "../../domain/reminders/event-time";
import { describeRecurrence } from "../../domain/reminders/recurrence";
import type { ConfirmedChange } from "../ports/quick-reply";
import type { ScheduleCommand } from "../ports/schedule-command";
export function confirmChange(question: string, change: ConfirmedChange) {
	return { operation: { action: "confirm_change" as const, question, change } };
}

// Resolve relative dates before a confirmation can cross midnight.
export function prepareSchedule(command: ScheduleCommand, now: number): ScheduleCommand {
	if (command.type !== "create_reminder" && command.type !== "update_reminder") return command;
	const { entry } = command;
	const parsed = normalizeReminderTitle(entry.title, now, entry.eventAt);
	return { ...command, entry: { ...entry, ...parsed } };
}

export function scheduleConfirmation(
	command: ScheduleCommand,
	title: string | undefined,
	approval = false,
) {
	if (!("key" in command)) return;
	const change = { type: "schedule" as const, command };
	switch (command.type) {
		case "create_task":
		case "create_reminder": {
			if (!approval) return;
			const { entry } = command;
			const label =
				command.type === "create_task"
					? `タスク（担当：${command.names.join("、")}）`
					: "リマインダー";
			return confirmChange(`${label}「${entry.title}」を${details(entry)}に登録しますか？`, change);
		}
		case "complete_task":
			return approval
				? confirmChange(`「${title}」の${command.due}のご自身の分を完了にしますか？`, change)
				: undefined;
		case "update_reminder":
			return confirmChange(
				`リマインダー「${title}」を「${command.entry.title}」（${details(command.entry)}）に変更しますか？`,
				change,
			);
		default: {
			const label = command.type === "change_task" ? "タスク" : "リマインダー";
			const op = { pause: "停止", resume: "再開", delete: "削除" }[command.op];
			return confirmChange(`${label}「${title}」を${op}しますか？`, change);
		}
	}
}
function details(entry: Extract<ScheduleCommand, { type: "create_reminder" }>["entry"]) {
	const at = entry.at.slice(0, 16).replace("T", " ");
	const recurrence = describeRecurrence(entry);
	if (!entry.eventAt) return `${at} 日本時間、${recurrence}`;
	const start = entry.eventAt.slice(0, 16).replace("T", " ");
	return `通知 ${at}、予定開始 ${start}（日本時間）、${recurrence}`;
}
