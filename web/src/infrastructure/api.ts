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
async function calendarPost(body: Action) {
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
	async change(action) {
		const data = await calendarPost(action);
		if ("url" in data) location.assign(data.url);
	},
};
export const briefingApi: import("../application/briefings").BriefingApi = {
	async read() {
		const response = await client.api.briefings.$get(
			{},
			{ init: { cache: "no-store", redirect: "error" } },
		);
		if (!response.ok) throw Error("Briefings unavailable");
		return response.json();
	},
	async save(settings) {
		const response = await client.api.briefings.$post(
			{},
			{
				init: {
					cache: "no-store",
					redirect: "error",
					headers: { "Content-Type": "application/json", "X-Family-Request": "1" },
					body: JSON.stringify(settings),
				},
			},
		);
		if (response.status === 409) return "conflict";
		if (!response.ok) throw Error("Save failed");
		return "ok";
	},
};

import { cardCsv } from "./card-csv";
export const assetApi: import("../application/assets").AssetApi = {
	cardCsv,
	async spending(month) {
		const r = await client.api.spending.$get(
			{},
			{ headers: { "X-Family-Month": month }, init: { cache: "no-store", redirect: "error" } },
		);
		if (!r.ok) throw Error("取得できませんでした。");
		return r.json();
	},
	async saveSpending(value) {
		const r = await client.api.spending.$post(
			{},
			{
				init: {
					method: "POST",
					cache: "no-store",
					redirect: "error",
					headers: { "Content-Type": "application/json", "X-Family-Request": "1" },
					body: JSON.stringify(value),
				},
			},
		);
		if (!r.ok)
			throw Error(
				r.status === 409
					? "先に変更がありました。再読み込みしてください。"
					: "対象月、利用日、件数を確認してください。",
			);
	},
	async load() {
		const response = await client.api.assets.$get(
			{},
			{ init: { cache: "no-store", redirect: "error" } },
		);
		if (!response.ok) throw Error("Unavailable");
		return response.json();
	},
	async check(mode) {
		const response = await client.api.assets.check.$post(
			{},
			{
				init: {
					method: "POST",
					cache: "no-store",
					redirect: "error",
					headers: { "Content-Type": "application/json", "X-Family-Request": "1" },
					body: JSON.stringify({ mode }),
				},
			},
		);
		if (response.status === 429) throw Error("実行間隔を空けて、1分後にお試しください。");
		if (!response.ok) throw Error("接続テストを実行できませんでした。");
		return response.json();
	},
	async change(body) {
		const response = await client.api.assets.$post(
			{},
			{
				init: {
					method: "POST",
					cache: "no-store",
					redirect: "error",
					headers: { "Content-Type": "application/json", "X-Family-Request": "1" },
					body: JSON.stringify(body),
				},
			},
		);
		if (!response.ok)
			throw Error(
				response.status === 409
					? "先に変更がありました。更新して確認してください。"
					: "入力内容とログイン状態を確認してください。",
			);
	},
};
