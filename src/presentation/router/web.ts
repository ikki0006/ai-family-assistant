import { Hono } from "hono";
import { z } from "zod";
import type { AssetPanel } from "../../application/ports/assets";
import type { CalendarSettings } from "../../application/ports/calendar-accounts";
import type {
	JobPage,
	LibraryQuery,
	SpacePage,
	TopicPage,
	TopicQuery,
} from "../../application/ports/library";
import type { listFamilyReminders } from "../../application/reminders/list-family-reminders";
import type {
	familyCollections,
	familyLists,
	familyTasks,
} from "../../application/schedules/family-overview";
import { assetRouter } from "./assets";
import { briefingRouter } from "./briefings";
import { type WebContext, calendarRouter } from "./calendar";

const ref = z.string().regex(/^[0-9a-f]{32}$/);
const number = z
	.string()
	.regex(/^[1-9][0-9]{0,8}$/)
	.transform(Number);
const documentKey = z.string().regex(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/);
function libraryQuery(headers: Headers): LibraryQuery | undefined {
	const raw = (name: string) => headers.get(`X-Family-${name}`) ?? undefined;
	const result = z
		.object({
			page: number,
			document: documentKey.optional(),
			version: number.optional(),
			revision: ref.optional(),
			run: ref.optional(),
			space: ref.optional(),
		})
		.safeParse({
			page: raw("Page") ?? "1",
			document: raw("Document"),
			version: raw("Version"),
			revision: raw("Revision"),
			run: raw("Run"),
			space: raw("Space"),
		});
	if (!result.success) return;
	const { page, document, version, revision, run, space } = result.data;
	if ((version && !document) || (revision && !version) || (run && document)) return;
	return {
		page,
		...(document ? { document } : {}),
		...(version ? { version } : {}),
		...(revision ? { revision } : {}),
		...(run ? { run } : {}),
		...(space ? { space } : {}),
	};
}
function spaceQuery(headers: Headers): LibraryQuery | undefined {
	const query = libraryQuery(headers);
	if (!query || query.document || query.run) return;
	const catalog = headers.get("X-Family-Catalog");
	if (catalog === null) return query;
	if (!query.space && catalog === "documents") return { ...query, all: true };
	if (query.space && (catalog === "jobs" || catalog === "topics" || catalog === "overview"))
		return { ...query, section: catalog };
	return;
}

export interface WebDependencies {
	assets?: AssetPanel;
	briefings?: import("../../application/ports/briefings").BriefingPanel;
	calendars?: CalendarSettings;
	webJobs(query: LibraryQuery): Promise<JobPage>;
	webTopics(query: TopicQuery): Promise<TopicPage | undefined>;
	webSpaces(query: LibraryQuery): Promise<SpacePage>;
	jobs(
		document?: string,
		version?: number,
	): Promise<import("../../domain/jobs/overview").ResearchOverview[]>;
	verify(assertion: string): Promise<unknown>;
	list(): ReturnType<typeof listFamilyReminders>;
	recurring(): ReturnType<typeof listFamilyReminders>;
	tasks(): ReturnType<typeof familyTasks>;
	lists(): ReturnType<typeof familyLists>;
	collections(): ReturnType<typeof familyCollections>;
	asset(url: string): Promise<Response>;
}

export function webRouter(web?: WebDependencies) {
	return new Hono<WebContext>()
		.use("*", async (c, next) => {
			await next();
			c.header("Cache-Control", "private, no-store");
			c.header("X-Content-Type-Options", "nosniff");
			c.header("Referrer-Policy", "no-referrer");
			c.header(
				"Content-Security-Policy",
				"default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
			);
		})
		.use("*", async (c, next) => {
			if (!web) return c.text("Webの利用設定が完了していません。", 503);
			const token = c.req.header("Cf-Access-Jwt-Assertion");
			if (!token) return c.text("ログインが必要です。", 401);
			try {
				const identity = await web.verify(token);
				if (
					identity &&
					typeof identity === "object" &&
					"owner" in identity &&
					typeof identity.owner === "string"
				)
					c.set("owner", identity.owner);
			} catch {
				return c.text("アクセス権を確認できません。", 403);
			}
			await next();
		})
		.route("/", assetRouter(web?.assets))
		.route("/", briefingRouter(web?.briefings))
		.route("/", calendarRouter(web?.calendars))
		.get("/api/reminders", async (c) => {
			if (!web) return c.json({ error: "unavailable" }, 503);
			return c.json({ reminders: await web.list() }, 200);
		})
		.get("/api/recurring", async (c) => {
			if (!web) return c.json({ error: "unavailable" }, 503);
			return c.json({ recurring: await web.recurring() }, 200);
		})
		.get("/api/jobs", async (c) => {
			if (!web) return c.json({ error: "unavailable" }, 503);
			const query = libraryQuery(c.req.raw.headers);
			if (!query || query.space) return c.json({ error: "invalid_request" }, 400);
			if (!c.req.header("X-Family-Page") && !query.run && !query.document)
				return c.json({ jobs: await web.jobs() }, 200);
			const data = await web.webJobs(query);
			if ((query.run || query.document) && !data.jobs.length)
				return c.json({ error: "not_found" }, 404);
			return c.json(data, 200);
		})
		.get("/api/topics", async (c) => {
			if (!web) return c.json({ error: "unavailable" }, 503);
			const query = libraryQuery(c.req.raw.headers);
			const topic = ref.optional().safeParse(c.req.header("X-Family-Topic"));
			const related = c.req.header("X-Family-Related");
			if (
				!query ||
				query.document ||
				query.run ||
				query.space ||
				!topic.success ||
				(related !== undefined && (!topic.data || related !== "1"))
			)
				return c.json({ error: "invalid_request" }, 400);
			const topics = await web.webTopics({
				page: query.page,
				...(topic.data ? { topic: topic.data } : {}),
				related: related === "1",
			});
			if (!topics) return c.json({ error: "not_found" }, 404);
			return c.json({ topics }, 200);
		})
		.get("/api/spaces", async (c) => {
			if (!web) return c.json({ error: "unavailable" }, 503);
			const query = spaceQuery(c.req.raw.headers);
			if (!query) return c.json({ error: "invalid_request" }, 400);
			const spaces = await web.webSpaces(query);
			if (query.space && !spaces.selected) return c.json({ error: "not_found" }, 404);
			return c.json({ spaces }, 200);
		})
		.get("/api/report", async (c) => {
			if (!web) return c.json({ error: "unavailable" }, 503);
			const query = libraryQuery(c.req.raw.headers);
			if (!query?.document || query.run || query.space)
				return c.json({ error: "invalid_document" }, 400);
			const [latest] = query.revision
				? (await web.webJobs(query)).jobs
				: await web.jobs(query.document, query.version);
			if (
				latest?.document?.key !== query.document ||
				(query.version && latest.document.version !== query.version)
			)
				return c.json({ error: "not_found" }, 404);
			const { version, markdown } = latest.document;
			return c.json({ goal: latest.goal, checked: latest.checked, version, markdown }, 200);
		})
		.get("/api/tasks", async (c) => {
			if (!web) return c.json({ error: "unavailable" }, 503);
			return c.json({ tasks: await web.tasks() }, 200);
		})
		.get("/api/lists", async (c) => {
			if (!web) return c.json({ error: "unavailable" }, 503);
			return c.json({ lists: await web.lists() }, 200);
		})
		.get("/api/collections", async (c) => {
			if (!web) return c.json({ error: "unavailable" }, 503);
			return c.json({ collections: await web.collections() }, 200);
		})
		.get("*", async (c) => {
			const url = new URL(c.req.url);
			if (!web) return c.notFound();
			if (url.pathname === "/app" || url.pathname === "/app/") url.pathname = "/app/index.html";
			else if (!/^\/app\/assets\/[\w.-]+\.(js|css|svg|webp)$/.test(url.pathname))
				return c.notFound();
			url.search = "";
			return web.asset(url.href);
		});
}

export type WebApi = ReturnType<typeof webRouter>;
