import { z } from "zod";

const repository = "ikki0006/ai-family-assistant";
const repo = z.object({ full_name: z.literal(repository) });
const published = z.object({
	number: z.number().int().positive().safe(),
	user: z.object({ login: z.literal("github-actions[bot]") }),
	base: z.object({ ref: z.literal("main"), repo }),
	head: z.object({ ref: z.string(), repo }),
});

// Public metadata only. Never forward Worker credentials or trust a URL from the response.
export async function findImprovementPull(id: string, version: number, fetcher: typeof fetch) {
	const branch = `improvement/${id}-v${version}`;
	const url = new URL(`https://api.github.com/repos/${repository}/pulls`);
	url.search = new URLSearchParams({
		head: `ikki0006:${branch}`,
		base: "main",
		state: "all",
		per_page: "5",
	}).toString();
	const response = await fetcher(url.toString(), {
		method: "GET",
		redirect: "error",
		headers: { Accept: "application/vnd.github+json", "User-Agent": "ai-family-assistant" },
		signal: AbortSignal.timeout(8000),
	});
	if (!response.ok) throw new Error("Improvement PR lookup failed");
	const rows: unknown = await response.json();
	if (!Array.isArray(rows)) throw new Error("Invalid PR response");
	for (const row of rows) {
		const result = published.safeParse(row);
		if (result.success && result.data.head.ref === branch) {
			const number = result.data.number;
			return { number, url: `https://github.com/${repository}/pull/${number}` };
		}
	}
}
