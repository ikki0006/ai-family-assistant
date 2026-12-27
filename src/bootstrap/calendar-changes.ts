import type { TurnPlan } from "../application/agent/run-agent";
import { proposeCalendarChange } from "../application/calendars/changes";
import type {
	CalendarApproval,
	CalendarIntent,
	Source,
} from "../application/ports/calendar-accounts";
import { accessToken, providers } from "../infrastructure/google-calendar/oauth";
import { personalEvents, writeEvent } from "../infrastructure/google-calendar/personal";
import { calendarAccounts } from "../infrastructure/persistence/d1/calendar-accounts";
import type { Bindings } from "./create-app";

export function calendarChanges(env: Bindings, group: string, actor: string) {
	if (
		!env.DB ||
		!group ||
		group !== env.LINE_ALLOWED_GROUP_ID?.trim() ||
		!actor ||
		actor === "unknown" ||
		!providers(env).google
	)
		return;
	const repo = calendarAccounts(env.DB, group);
	async function current(ref: string, version: number, name: string) {
		return (await repo.editable(actor)).find(
			(s) => s.ref === ref && s.version === version && s.name === name,
		);
	}
	async function list(row: Source, date: string) {
		const until = new Date(Date.parse(date) + 86400000).toISOString().slice(0, 10);
		return personalEvents(row, await accessToken(env, row), date, until, true);
	}
	return {
		async propose(
			source: string,
			intent: CalendarIntent,
			guard: (check: () => Promise<boolean>) => void,
		): Promise<TurnPlan> {
			try {
				return await proposeCalendarChange(
					actor,
					source,
					intent,
					await repo.editable(actor),
					list,
					(row) => guard(async () => !!(await current(row.ref, row.version, row.name))),
				);
			} catch {
				return {
					answer: "Googleカレンダーの予定を確認できませんでした。連携状態を確認してください。",
				};
			}
		},
		async apply(approval: CalendarApproval, sourceExists: () => boolean) {
			const { change, version, ownerName } = approval;
			const stale = "依頼や編集権限が変わったため、実行しませんでした。もう一度依頼してください。";
			if (actor !== approval.actor || !sourceExists()) return stale;
			try {
				const row = await current(change.ref, version, ownerName);
				if (!row) return stale;
				await writeEvent(row, await accessToken(env, row), change, async () => {
					if (!(await current(change.ref, version, ownerName)) || !sourceExists())
						throw Error("Expired approval");
				});
				const verb = change.remove ? "削除" : change.event ? "変更" : "追加";
				return `Googleカレンダーの予定を${verb}しました。`;
			} catch {
				return "操作結果を確認できませんでした。再度依頼する前にGoogleカレンダーで最新の予定を確認してください。";
			}
		},
	};
}
