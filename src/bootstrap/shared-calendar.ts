import { combinedCalendar } from "../application/calendars/combine";
import type { FamilyCalendar } from "../application/ports/family-calendar";
import { googleCalendar } from "../infrastructure/google-calendar/client";
import { accessToken, providers } from "../infrastructure/google-calendar/oauth";
import { personalEvents } from "../infrastructure/google-calendar/personal";
import { calendarAccounts } from "../infrastructure/persistence/d1/calendar-accounts";
import type { Bindings } from "./create-app";

export function sharedCalendar(
	env: Bindings,
	group: string,
	speaker: string,
	guard: (fn: () => Promise<boolean>) => void,
): FamilyCalendar | undefined {
	if (!group || env.LINE_ALLOWED_GROUP_ID?.trim() !== group) return;
	const { GOOGLE_SERVICE_ACCOUNT_JSON: json, GOOGLE_FAMILY_CALENDAR_ID: id, DB: db } = env;
	const legacy = json?.trim() && id?.trim() ? googleCalendar(json, id.trim()) : undefined;
	if (!db || !providers(env).google) return legacy;
	const repo = calendarAccounts(db, group);
	return {
		async list(start, end) {
			const rows = await repo.shared();
			const stamp = rows.map((r) => [r.ref, r.version, r.name]);
			const current = async () =>
				JSON.stringify(stamp) ===
				JSON.stringify((await repo.shared()).map((r) => [r.ref, r.version, r.name]));
			guard(current);
			const tokens = new Map<string, Promise<string>>();
			const sources: { label: string; calendar: FamilyCalendar }[] = rows.slice(0, 10).map((s) => ({
				label: s.speaker === speaker ? "質問者本人" : s.name,
				calendar: {
					async list(a, b) {
						const token = tokens.get(s.connection) ?? accessToken(env, s);
						tokens.set(s.connection, token);
						return personalEvents(s, await token, a, b, false);
					},
				},
			}));
			if (legacy) sources.push({ label: "家族共有", calendar: legacy });
			const page = await combinedCalendar(sources).list(start, end);
			if (!(await current())) throw Error("Calendar permissions changed");
			return { ...page, truncated: page.truncated || rows.length > 10 };
		},
	};
}
