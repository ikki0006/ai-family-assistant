// Public JSON payloads only. Keep this module free of handlers, bindings and HTTP types.
import type { JSONParsed } from "hono/utils/types";
import type { AssetChange, AssetPanel } from "../../application/ports/assets";
import type { BriefingPanel } from "../../application/ports/briefings";
import type { BrowserResult } from "../../application/ports/browser-check";
import type { AccountSettings } from "../../application/ports/calendar-accounts";
import type { JobPage, SpacePage, TopicPage } from "../../application/ports/library";
import type { listFamilyReminders } from "../../application/reminders/list-family-reminders";
import type {
	familyCollections,
	familyLists,
	familyTasks,
} from "../../application/schedules/family-overview";
import type { Label } from "../../domain/assets/value";

import type { CalendarAction } from "./calendar-input";

type Reminders = Awaited<ReturnType<typeof listFamilyReminders>>;
export type WebData = {
	browserCheck: BrowserResult;
	read: JSONParsed<{
		spending: Awaited<ReturnType<AssetPanel["spending"]>>;
		reminders: { reminders: Reminders };
		recurring: { recurring: Reminders };
		tasks: { tasks: Awaited<ReturnType<typeof familyTasks>> };
		lists: { lists: Awaited<ReturnType<typeof familyLists>> };
		collections: { collections: Awaited<ReturnType<typeof familyCollections>> };
		jobs: JobPage;
		spaces: { spaces: SpacePage };
		topics: { topics: TopicPage };
		briefings: {
			settings: Awaited<ReturnType<BriefingPanel["load"]>>;
			stats: Awaited<ReturnType<BriefingPanel["stats"]>>;
		};
		calendar: AccountSettings;
		assets: Awaited<ReturnType<AssetPanel["web"]>> & {
			viewer: string;
			categories: Label["category"][];
			plans: Label["plan"][];
			liquidity: Label["liquid"][];
		};
	}>;
	write: {
		spending: Parameters<AssetPanel["saveSpending"]>[0];
		assets: AssetChange;
		calendar: CalendarAction;
		briefings: Awaited<ReturnType<BriefingPanel["load"]>>;
	};
};
