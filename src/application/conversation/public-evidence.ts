import type { SearchResult } from "../ports/web-search";

// Only use the sources that fit the final model request. The subject comes from
// the selected public candidate, never from generated answer text.
export type PublicEvidence =
	| { unavailable: string; subject?: string }
	| { subject: string; at: string; url: string | undefined; fact?: string };

export function publicEvidence(
	subject: string,
	at: string,
	sources: SearchResult[],
	raw: string,
): PublicEvidence {
	const match = (r: SearchResult) =>
		r.url.length <= 300 &&
		/^https?:\/\/\S+$/u.test(r.url) &&
		[r.title, r.content].some((s) =>
			s
				.normalize("NFKC")
				.split(/[|:「」【】()、。]/u)
				.some((field) => field.trim() === subject || field.trim().startsWith(`${subject} `)),
		);
	const fallback = { subject, at, url: sources.find(match)?.url };
	try {
		const { source, fact } = JSON.parse(raw.trim().replace(/^```(?:json)?\s*|\s*```$/gu, ""));
		const row = Number.isInteger(source) ? sources[source] : undefined;
		if (
			!row ||
			!match(row) ||
			typeof fact !== "string" ||
			!fact.trim() ||
			fact.length > 60 ||
			!row.content.includes(fact) ||
			/複合|テナント|ではな|でない|ではありませ|閉店|閉業/.test(row.content)
		)
			return fallback;
		return { subject, at, url: row.url, fact };
	} catch {
		return fallback;
	}
}
