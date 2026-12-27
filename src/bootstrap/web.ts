import { listFamilyReminders } from "../application/reminders/list-family-reminders";
import {
	familyCollections,
	familyLists,
	familyTasks,
} from "../application/schedules/family-overview";
import { createAccessVerifier } from "../infrastructure/auth/cloudflare-access";
import type { CalendarBindings } from "../infrastructure/google-calendar/oauth";
import { briefingSettings } from "../infrastructure/persistence/d1/briefings";
import { createFamilyLists } from "../infrastructure/persistence/d1/family-lists";
import { createFamilyTasks } from "../infrastructure/persistence/d1/family-tasks";
import { createGarbageScheduleStore } from "../infrastructure/persistence/d1/garbage-schedule";
import { createReminderRepository } from "../infrastructure/persistence/d1/reminders";
import type { WebDependencies } from "../presentation/router/web";
import { assetPanel } from "./assets";
import { calendarSettings } from "./calendar-settings";

export interface WebBindings extends CalendarBindings {
	ASSETS?: Pick<Fetcher, "fetch">;
	WEB_ACCESS_TEAM?: string;
	WEB_ACCESS_AUD?: string;
	WEB_ACCESS_EMAILS?: string;
}

export function createWeb(
	env: WebBindings & {
		CONVERSATIONS?: {
			idFromName(group: string): DurableObjectId;
			get(id: DurableObjectId): {
				briefingStats?(): Promise<import("../domain/proactive/schedule").BriefingStats>;
				researchOverview?: WebDependencies["jobs"];
				webJobs?: WebDependencies["webJobs"];
				webTopics?: WebDependencies["webTopics"];
				webSpaces?: WebDependencies["webSpaces"];
			};
		};
		DB?: D1Database;
		LINE_ALLOWED_GROUP_ID?: string;
		MCP_ACCESS_AUD?: string;
		ASSET_MCP_ACCESS_AUD?: string;
	},
): WebDependencies | undefined {
	const { DB, ASSETS, WEB_ACCESS_TEAM: team, WEB_ACCESS_AUD: audience } = env;
	const group = env.LINE_ALLOWED_GROUP_ID?.trim();
	const emails = env.WEB_ACCESS_EMAILS?.split(",").map((s) => s.trim());
	if (!DB || !ASSETS || !group || !/^C[0-9a-f]{32}$/.test(group)) return;
	if (
		!team ||
		!/^[a-z0-9-]{1,63}$/.test(team) ||
		!audience?.trim() ||
		audience === env.MCP_ACCESS_AUD ||
		audience === env.ASSET_MCP_ACCESS_AUD
	)
		return;
	if (!emails?.length || emails.some((s) => !/^\S+@\S+\.\S+$/.test(s))) return;
	const verify = createAccessVerifier({
		issuer: `https://${team}.cloudflareaccess.com`,
		audience,
		emails,
	});
	const repo = createReminderRepository(DB);
	return {
		verify,
		assets: assetPanel(DB, group),
		briefings: {
			...briefingSettings(DB, group),
			stats: async () => {
				const ns = env.CONVERSATIONS;
				return (
					ns
						?.get(ns.idFromName(group))
						.briefingStats?.()
						.catch(() => null) ?? null
				);
			},
		},
		calendars: calendarSettings(env, DB, group),
		webJobs: async (query) => {
			const ns = env.CONVERSATIONS;
			const agent = ns?.get(ns.idFromName(group));
			if (!agent?.webJobs) throw Error("Research unavailable");
			return agent.webJobs(query);
		},
		webTopics: async (query) => {
			const ns = env.CONVERSATIONS;
			const agent = ns?.get(ns.idFromName(group));
			if (!agent?.webTopics) throw Error("Topics unavailable");
			return agent.webTopics(query);
		},
		webSpaces: async (query) => {
			const ns = env.CONVERSATIONS;
			const agent = ns?.get(ns.idFromName(group));
			if (!agent?.webSpaces) throw Error("Spaces unavailable");
			return agent.webSpaces(query);
		},
		jobs: async (document, version) => {
			const ns = env.CONVERSATIONS;
			const agent = ns?.get(ns.idFromName(group));
			if (!agent?.researchOverview) throw new Error("Research unavailable");
			return agent.researchOverview(document, version);
		},
		list: () => listFamilyReminders(repo, group),
		recurring: () => listFamilyReminders(repo, group, true),
		tasks: () => familyTasks(createFamilyTasks(DB), group, Date.now()),
		lists: () => familyLists(createFamilyLists(DB), group),
		collections: () => familyCollections(createGarbageScheduleStore(DB), Date.now()),
		asset: (url) => ASSETS.fetch(url),
	};
}
