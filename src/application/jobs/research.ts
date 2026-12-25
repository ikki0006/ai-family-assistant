import type { ResearchJob } from "../../domain/jobs/research";
import type { ReadTool } from "../ports/read-tools";
import type { TextGenerator } from "../ports/text-generator";
import type { SearchResult, WebSearch } from "../ports/web-search";
import { researchPrompt } from "../prompts/research";

interface Context {
	document?: string | undefined;
	related(): Promise<{ goal: string; last: string; checked: number }[]>;
	reserveExtra(): Promise<boolean>;
}

function contextTools(job: ResearchJob, ctx: Context, search: WebSearch, extra: SearchResult[]) {
	const tools: ReadTool[] = [
		{
			name: "read_related_research",
			description: "今回の話題に限り、他の調査の直近結果を最大3件取得する。日時はUnixミリ秒。",
			read: async () => JSON.stringify(await ctx.related()),
		},
	];
	const query = job.extra_query;
	if (query && query !== job.query)
		tools.push({
			name: "extra_search",
			description: "承認済みの追加検索語で比較資料を取得する。引数は指定しない。",
			read: async () => {
				if (!(await ctx.reserveExtra())) return "追加検索は利用できません。未確認としてください。";
				extra.push(...(await search.search(query)));
				return JSON.stringify(extra);
			},
		});
	return tools;
}

export async function investigate(
	job: ResearchJob,
	search: WebSearch,
	generator: (tools: ReadTool[]) => TextGenerator,
	now: number,
	context: Context,
) {
	const sources = await search.search(job.query);
	if (!sources.length) throw new Error("No evidence");
	const extra: SearchResult[] = [];
	const ai = generator(contextTools(job, context, search, extra));
	const raw = await ai.generate({
		system: researchPrompt,
		messages: [
			{
				role: "user",
				content: JSON.stringify({
					goal: job.goal,
					optionalSearch: job.extra_query,
					previous: job.last,
					document: context.document,
					checkedAt: new Date(now).toISOString(),
					sources,
				}),
			},
		],
	});
	const data: unknown = JSON.parse(raw.trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/g, ""));
	if (
		!data ||
		typeof data !== "object" ||
		!("summary" in data) ||
		typeof data.summary !== "string" ||
		!data.summary.trim() ||
		data.summary.length > 800 ||
		!("notify" in data) ||
		typeof data.notify !== "boolean"
	)
		throw new Error("Invalid research result");
	const urls = [...new Set([sources[0], ...extra, ...sources].map((s) => s?.url))]
		.filter((url): url is string => !!url && url.length <= 300)
		.slice(0, 2);
	const summary = [data.summary.trim(), ...urls].join("\n");
	const body = data.summary.trim();
	const repeated =
		context.document !== undefined &&
		(context.document.split("\n\n").some((part) => part.split(/\nhttps?:\/\//)[0] === body) ||
			job.last.split(/\nhttps?:\/\//)[0] === body);
	return { summary, notify: data.notify && !repeated && summary !== job.last };
}
