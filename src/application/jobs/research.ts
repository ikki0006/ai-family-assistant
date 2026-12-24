import type { ResearchJob } from "../../domain/jobs/research";
import type { TextGenerator } from "../ports/text-generator";
import type { WebSearch } from "../ports/web-search";
import { researchPrompt } from "../prompts/research";

export async function investigate(
	job: ResearchJob,
	search: WebSearch,
	ai: TextGenerator,
	now: number,
) {
	const sources = await search.search(job.query);
	if (!sources.length) throw new Error("No evidence");
	const raw = await ai.generate({
		system: researchPrompt,
		messages: [
			{
				role: "user",
				content: JSON.stringify({
					goal: job.goal,
					previous: job.last,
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
	const urls = sources
		.filter((s) => s.url.length <= 300)
		.slice(0, 2)
		.map((s) => s.url);
	const summary = [data.summary.trim(), ...urls].join("\n");
	return { summary, notify: data.notify && summary !== job.last };
}
