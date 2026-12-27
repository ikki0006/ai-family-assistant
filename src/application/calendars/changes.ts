import { formatJst } from "../../domain/reminders/recurrence";
import { confirmChange } from "../agent/approval-policy";
import type { TurnPlan } from "../agent/run-agent";
import type {
	CalendarChange,
	CalendarEntry,
	CalendarIntent,
	Source,
} from "../ports/calendar-accounts";

const millis = (local: string) => Date.parse(`${local.replace(" ", "T")}:00+09:00`);
function prepareChange(
	ref: string,
	intent: CalendarIntent,
	previous?: CalendarEntry,
): CalendarChange | undefined {
	const { title, start, op, newStart, newTitle, end } = intent;
	if (op === "create" && !newTitle && !newStart && end && end > start)
		return { ref, title, start, end };
	if (!previous?.event || !previous.etag || previous.allDay) return;
	const target = { ref, event: previous.event, etag: previous.etag };
	const until = previous.endExclusive.replace(" ", "T");
	if (op === "delete" && !newTitle && !newStart && !end)
		return { ...target, title, start, end: until, remove: true };
	if (op !== "update") return;
	const from = newStart ?? start;
	const to = end ?? formatJst(millis(from) + millis(until) - millis(start)).replace(" ", "T");
	if (from >= to || (from === start && to === until && (!newTitle || newTitle === title))) return;
	return { ...target, title: newTitle ?? title, start: from, end: to };
}
function describe(title: string, start: string, end: string) {
	return `「${title}」\n${start.replace("T", " ")}〜${start.slice(0, 10) === end.slice(0, 10) ? end.slice(11) : end.replace("T", " ")}`;
}

export async function proposeCalendarChange(
	actor: string,
	source: string,
	intent: CalendarIntent,
	calendars: Source[],
	list: (target: Source, date: string) => Promise<{ events: CalendarEntry[]; truncated: boolean }>,
	guard: (target: Source) => void,
): Promise<TurnPlan> {
	const matches = calendars.filter(
		(row) =>
			(intent.owner && intent.owner !== "自分"
				? row.name === intent.owner
				: row.speaker === actor) &&
			(!intent.calendar || row.label === intent.calendar),
	);
	const target = matches[0];
	if (!target)
		return {
			answer:
				"編集できるカレンダーが見つかりません。Webの歯車から予定名と時間を共有し、LINEからの編集を許可してください。",
		};
	if (matches.length !== 1)
		return { answer: "対象を一つに絞れませんでした。持ち主とカレンダー名を指定してください。" };
	guard(target);
	let previous: CalendarEntry | undefined;
	if (intent.op !== "create") {
		const page = await list(target, intent.start.slice(0, 10));
		const candidates = page.events.filter(
			(e) => e.title === intent.title && e.start === intent.start.replace("T", " "),
		);
		if (page.truncated || candidates.length !== 1 || !candidates[0]?.event)
			return {
				answer:
					"編集できる予定を一つに絞れませんでした。現在の予定名と開始日時を確認してください。非公開・終日・繰り返し・招待のある予定はGoogleカレンダーで操作してください。",
			};
		previous = candidates[0];
	}
	const change = prepareChange(target.ref, intent, previous);
	if (!change) return { answer: "予定の変更内容と開始・終了日時を確認してください。" };
	const label = target.label.replace(/\s+/gu, " ").slice(0, 150);
	const before =
		previous && !change.remove
			? `変更前：${describe(previous.title, previous.start, previous.endExclusive)}\n変更後：`
			: "";
	const verb = { create: "追加", update: "変更", delete: "削除" }[intent.op];
	const question = `Googleカレンダーの予定を${verb}しますか？\n${target.name} • ${label}（日本時間）\n${before}${describe(change.title, change.start, change.end)}`;
	return confirmChange(question, {
		type: "calendar",
		actor,
		source,
		version: target.version,
		ownerName: target.name,
		change,
	});
}
