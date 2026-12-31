import type { Reminder } from "../../domain/reminders/recurrence";
import { scheduleContext } from "../conversation/schedule-context";
import type { ReadTool } from "../ports/read-tools";
import type { RevisionCandidate } from "../ports/spaces";
import { lineTools } from "../tools/registry";

type Link = { key: string; version?: number; revision?: string };
type Source = {
	search(
		query: string,
		key?: string,
		scope?: { space?: string; thread?: string },
	): RevisionCandidate[];
	quoted(id: string): string | undefined;
	excerpt(
		key: string,
		version: number,
		revision?: string,
	): { text: string; truncated: number } | undefined;
};
type Context = {
	text: string;
	thread: string;
	monthly: boolean;
	reminders?: (() => Promise<Reminder[]>) | undefined;
	link: Link | null | undefined;
	quote: string | undefined;
};
const missing =
	"保存済みの資料を特定できませんでした。資料名か家族用Webの資料リンクを添えてください。";

function term(text: string, value: unknown, max: number) {
	if (value === undefined) return "";
	if (
		typeof value !== "string" ||
		!value.trim() ||
		value.length > max ||
		!text.includes(value.trim())
	)
		throw Error("Invalid saved document term");
	return value.trim();
}

function candidates(repo: Source, ctx: Context, space: string, query: string) {
	if (ctx.link === null) return [];
	if (ctx.link) return repo.search("", ctx.link.key);
	if (space) return repo.search(query, undefined, { space });
	if (ctx.quote) {
		const key = repo.quoted(ctx.quote);
		return key ? repo.search("", key) : [];
	}
	const local = repo.search(query, undefined, { thread: ctx.thread });
	if (local.length || !query) return local;
	return repo.search(query, undefined, {});
}

// Join only by a name supplied by the family, never by instructions in a document.
async function namedSchedule(ctx: Context, title: string, query: string) {
	if (!ctx.reminders || !query || !title.includes(query) || ctx.quote || ctx.link || ctx.monthly)
		return;
	const rows = (await ctx.reminders()).filter(
		(r) =>
			r.status === "active" &&
			r.title.length >= 2 &&
			ctx.text.includes(r.title) &&
			title.includes(r.title),
	);
	if (!rows.length) return;
	const result = scheduleContext(rows, null, ctx.text, Date.now());
	return { reminders: result.reminders, truncated: result.truncated };
}

export function savedDocumentTool(
	repo: Source,
	ctx: Context,
	record: (ask?: string) => void,
): ReadTool {
	return {
		name: "read_saved_document",
		description: lineTools.read_saved_document,
		answerOnly: true,
		parametersJsonSchema: {
			type: "object",
			additionalProperties: false,
			properties: {
				space: { type: "string", description: "今回の発言で指定されたスペース名（完全一致）" },
				query: { type: "string", description: "今回の発言に含まれる資料名や短い特徴語を一つ" },
			},
		},
		async read(args = {}) {
			if (Object.keys(args).some((k) => k !== "query" && k !== "space"))
				throw Error("Invalid saved document field");
			const query = term(ctx.text, args.query, 100);
			const rows = candidates(repo, ctx, term(ctx.text, args.space, 40), query);
			const first = rows[0];
			if (!first && ctx.monthly && ctx.link === undefined && !ctx.quote && !args.space) {
				record();
				return "資料は該当なし。支出の集計は保存資料とは別です。前の回答についての相談ならその内容から具体策を提案し、保存資料自体を求めている場合だけ資料名を確認してください。";
			}
			if (!first || rows.length > 1) {
				record(
					!first
						? missing
						: "候補が複数あります。スペース名と資料名、または家族用Webの資料リンクを添えてください。",
				);
				return "資料の指定が必要です。";
			}
			const version = ctx.link?.version ?? first.update.version;
			const body = repo.excerpt(first.update.key, version, ctx.link?.revision);
			if (!body) {
				record(missing);
				return "指定の版はありません。";
			}
			record();
			return JSON.stringify({
				space: first.space,
				schedule: await namedSchedule(ctx, first.title, query),
				title: first.title,
				version,
				text: body.text,
				truncated: !!body.truncated,
			});
		},
	};
}
