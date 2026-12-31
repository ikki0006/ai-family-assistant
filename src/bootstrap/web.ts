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
import { rules } from "../infrastructure/persistence/d1/memory-rules";
import { checkCounts, weatherAtRevision } from "../infrastructure/persistence/d1/public-checks";
import { createReminderRepository } from "../infrastructure/persistence/d1/reminders";
import type { WebDependencies } from "../presentation/router/web";
import { assetPanel } from "./assets";
import { calendarSettings } from "./calendar-settings";
import { collectionStore } from "./collection-check";
import { describeRule } from "./memory-rules";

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
				webJobs?: WebDependencies["webJobs"];
				webTopics?: WebDependencies["webTopics"];
				webSpaces?: WebDependencies["webSpaces"];
			};
		};
		DB?: D1Database;
		LINE_ALLOWED_GROUP_ID?: string;
		MCP_ACCESS_AUD?: string;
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
		audience === env.MCP_ACCESS_AUD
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
			async memoryRules() {
				const [pauses, purposes] = await Promise.all([
					rules(DB, group, "pause"),
					rules(DB, group, "purpose"),
				]);
				return { pauses: pauses.map(describeRule), purposes: purposes.map(describeRule) };
			},
			stats: async () => {
				const ns = env.CONVERSATIONS;
				const stats = await ns
					?.get(ns.idFromName(group))
					.briefingStats?.()
					.catch(() => null);
				return stats
					? {
							...stats,
							weatherFetch: await weatherAtRevision(DB, group, stats.weatherTrace?.revision),
							morningFetch: await weatherAtRevision(DB, group, stats.morningTrace?.revision),
							checks: await checkCounts(DB, group, Date.now()),
						}
					: null;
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
		list: () => listFamilyReminders(repo, group),
		recurring: () => listFamilyReminders(repo, group, true),
		tasks: () => familyTasks(createFamilyTasks(DB), group, Date.now()),
		lists: () => familyLists(createFamilyLists(DB), group),
		collections: () => familyCollections(collectionStore(DB, group), Date.now()),
		asset: (url) => ASSETS.fetch(url),
	};
}
