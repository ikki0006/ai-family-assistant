import { hc } from "hono/client";
import type { WebApi } from "../../../src/presentation/router/web";
import { type LoadPage, MissingItem, SignInRequired } from "../application/list";

const client = hc<WebApi>("/app");
function libraryHeaders(hash: string, section: string) {
	const [path = "", page = "1"] = hash.split(":");
	const headers: Record<string, string> = { "X-Family-Page": page };
	if (!path) return headers;
	if (section === "topics") {
		const match = /^(topic|related)-([a-f0-9]{32})$/.exec(path);
		if (!match?.[2]) throw new MissingItem();
		headers["X-Family-Topic"] = match[2];
		if (match[1] === "related") headers["X-Family-Related"] = "1";
		return headers;
	}
	if (section === "spaces") {
		if (path === "documents") return { ...headers, "X-Family-Catalog": "documents" };
		const match = /^space-([a-f0-9]{32})(?:\.(jobs|topics|overview))?$/.exec(path);
		if (!match?.[1]) throw new MissingItem();
		headers["X-Family-Space"] = match[1];
		if (match[2]) headers["X-Family-Catalog"] = match[2];
		return headers;
	}
	return jobHeaders(path, headers);
}
function jobHeaders(path: string, headers: Record<string, string>) {
	const doc = /^doc-([a-f0-9-]{36})(?:\.(\d+)\.([a-f0-9]{32}))?$/.exec(path);
	if (doc?.[1]) {
		headers["X-Family-Document"] = doc[1];
		if (doc[2] && doc[3]) {
			headers["X-Family-Version"] = doc[2];
			headers["X-Family-Revision"] = doc[3];
		}
	} else if (/^run-[a-f0-9]{32}$/.test(path)) headers["X-Family-Run"] = path.slice(4);
	else throw new MissingItem();
	return headers;
}
export const loadPage: LoadPage = async (section, hash) => {
	const response = await client.api[section].$get(
		{},
		{
			init: {
				headers:
					section === "jobs" || section === "spaces" || section === "topics"
						? libraryHeaders(hash, section)
						: {},
				cache: "no-store",
				redirect: "manual",
			},
		},
	);
	if ([401, 403].includes(response.status) || response.type === "opaqueredirect")
		throw new SignInRequired();
	if (response.status === 404) throw new MissingItem();
	if (!response.ok) throw new Error("unavailable");
	return response.json();
};

import type { Action, CalendarApi } from "../application/calendar";
async function calendarPost(body: Action | { type: "events"; ref: string; start: string }) {
	const response = await client.api.calendar.$post(
		{},
		{
			init: {
				cache: "no-store",
				redirect: "error",
				headers: { "Content-Type": "application/json", "X-Calendar-Request": "1" },
				body: JSON.stringify(body),
			},
		},
	);
	if (!response.ok) throw Error("Calendar unavailable");
	return response.json();
}
export const calendarApi: CalendarApi = {
	async settings() {
		const response = await client.api.calendar.$get(
			{},
			{ init: { cache: "no-store", redirect: "error" } },
		);
		if (!response.ok) throw Error("Calendar unavailable");
		return response.json();
	},
	async events(ref, start) {
		const data = await calendarPost({ type: "events", ref, start });
		if (!("events" in data)) throw Error("No events response");
		return data;
	},
	async change(action) {
		const data = await calendarPost(action);
		if ("url" in data) location.assign(data.url);
	},
};
