import type { ReadTool } from "../ports/read-tools";
import type { HistoryFilter, ThreadRepository } from "../ports/thread-repository";
import { lineTools } from "../tools/registry";

type Args = Record<string, unknown>;
const query = { type: "string", description: "検索する単語。短い語を一つ指定" };
const thread = { type: "string", description: "search_threads が返した話題ID" };
const limit = { type: "integer", minimum: 1, maximum: 10 };
function stringValue(value: unknown) {
	if (typeof value !== "string" || !value.trim() || value.length > 100)
		throw Error("Invalid search");
	return value.trim();
}
function count(value: unknown) {
	if (value === undefined) return 5;
	if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 10)
		throw Error("Invalid limit");
	return value;
}
function day(value: unknown) {
	const text = stringValue(value);
	const date = Date.parse(`${text}T00:00:00Z`);
	if (!Number.isFinite(date) || new Date(date).toISOString().slice(0, 10) !== text)
		throw Error("Invalid date");
	return date - 9 * 3600000;
}
function filter(args: Args): HistoryFilter {
	const options: HistoryFilter = { query: stringValue(args.query), limit: count(args.limit) };
	if (args.from !== undefined) options.from = day(args.from);
	if (args.to !== undefined) options.to = day(args.to) + 86400000;
	if (args.thread !== undefined) options.thread = stringValue(args.thread);
	if (args.speaker !== undefined) options.speaker = stringValue(args.speaker);
	return options;
}
function tool(
	name: "search_threads" | "get_thread" | "search_conversations",
	properties: Args,
	required: string[],
	run: (args: Args) => Promise<unknown>,
): ReadTool {
	return {
		name,
		history: true,
		description: lineTools[name],
		parametersJsonSchema: { type: "object", properties, required, additionalProperties: false },
		async read(args = {}) {
			if (Object.keys(args).some((k) => !Object.hasOwn(properties, k)))
				throw Error("Invalid field");
			return JSON.stringify(await run(args));
		},
	};
}
export function conversationTools(repo: ThreadRepository, before: number): ReadTool[] {
	const date = { type: "string", description: "日本時間 YYYY-MM-DD（当日を含む）" };
	return [
		tool("search_threads", { query, limit }, [], async (args) =>
			repo.threads
				.list(args.query === undefined ? "" : stringValue(args.query), count(args.limit))
				.map(({ id, title, summary, status, last_message_at }) => ({
					id,
					title,
					status,
					summary: summary.slice(0, 200),
					at: new Date(last_message_at).toISOString(),
				})),
		),
		tool("get_thread", { thread, limit }, ["thread"], async (args) => {
			const topic = repo.threads.get(stringValue(args.thread));
			if (!topic) return null;
			const messages = await repo.search(
				{ query: "", thread: topic.id, limit: count(args.limit) },
				before,
			);
			return {
				title: topic.title,
				summary: topic.summary,
				status: topic.status,
				messages: messages.reverse(),
			};
		}),
		tool(
			"search_conversations",
			{
				query,
				thread,
				limit,
				from: date,
				to: date,
				speaker: { type: "string", description: "話者ID（任意）" },
			},
			["query"],
			async (args) => repo.search(filter(args), before),
		),
	];
}
