import { formatJst, parseJst } from "../../core/jst";
import type { ConversationMessage } from "../conversation/conversation";
import type { ScheduleCommand } from "../ports/schedule-command";

type ReminderWrite = Extract<ScheduleCommand, { type: "create_reminder" | "update_reminder" }>;
export type DateConfirmation = {
	action: "confirm_dates";
	question: string;
	options: { label: string; command: ReminderWrite }[];
};

const day = 86400000;
function shift(value: string, delta: number) {
	return `${formatJst(parseJst(value) + delta).replace(" ", "T")}:00+09:00`;
}

type Source = Pick<ConversationMessage, "text" | "occurredAt">;
function ambiguousDay(message: Source) {
	const sent = formatJst(message.occurredAt);
	if (sent.slice(11) >= "04:00") return;
	const text = message.text.normalize("NFKC");
	if (!/明日|あした|アシタ|あす|アス(?![ァ-ヶ])/u.test(text)) return;
	if (/\d{1,2}(?:月|[/-])\d{1,2}|\d{1,2}日(?!間|前|後)/u.test(text)) return;
	return [sent.slice(0, 10), formatJst(message.occurredAt + day).slice(0, 10)];
}

function shiftEntry(entry: ReminderWrite["entry"], delta: number) {
	const at = shift(entry.at, delta);
	return entry.eventAt ? { ...entry, at, eventAt: shift(entry.eventAt, delta) } : { ...entry, at };
}
function when(value: string) {
	return value.slice(5, 16).replace("-", "/").replace("T", " ");
}
function describe({ at, eventAt }: ReminderWrite["entry"]) {
	return eventAt ? `開始 ${when(eventAt)}（通知 ${when(at)}）` : `通知 ${when(at)}`;
}

// Only validate the date value after the LINE planner has selected a reminder write.
export function reminderDates(
	command: ScheduleCommand,
	message: Source,
	now: number,
	title?: string,
): DateConfirmation | undefined {
	if (command.type !== "create_reminder" && command.type !== "update_reminder") return;
	const { entry } = command;
	if (entry.kind !== "once") return;
	const dates = ambiguousDay(message);
	if (!dates) return;
	const anchor = dates.indexOf((entry.eventAt ?? entry.at).slice(0, 10));
	if (anchor < 0) return;
	const create = command.type === "create_reminder";
	const action = create ? "登録" : "変更";
	const options = dates
		.map((date, i) => ({
			label: `${i === 0 ? "今日" : "明日"}${date.slice(5).replace("-", "/")}に${action}`,
			command: { ...command, entry: shiftEntry(entry, (i - anchor) * day) },
		}))
		.filter((o) => parseJst(o.command.entry.at) > now);
	const lines = options.map((o) => describe(o.command.entry));
	if (!options.length) return;
	const target = create ? `「${entry.title}」` : `「${title}」→「${entry.title}」`;
	const ask =
		options.length === 2 ? `どちらの日付で${action}しますか？` : `この日時で${action}しますか？`;
	return {
		action: "confirm_dates",
		question: `日付が変わったので確認です。\n${target}\n${ask}\n${lines.join("\n")}`,
		options,
	};
}
