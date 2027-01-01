import type { SearchResult } from "../ports/web-search";

// Only use the sources that fit the final model request. The subject comes from
// the selected public candidate, never from generated answer text.
export type PublicEvidence =
	| { unavailable: string; subject?: string }
	| { subject: string; at: string; url: string | undefined; fact?: string; mixed?: true };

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
	const origin = sources.find(match);
	const fallback = { subject, at, url: origin?.url };
	const mixed = sources.filter(match).map((r) => mixedFacility(r.content, subject));
	if (mixed.some(Boolean)) return mixed.every(Boolean) ? { ...fallback, mixed: true } : fallback;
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

function mixedFacility(content: string, subject: string) {
	const claim = content.normalize("NFKC").trim();
	if (/では|じゃな|ない|ありません|除く|別の|隣|向かい|近く|かつて|閉|跡地|他の|以外/.test(claim))
		return false;
	const label = claim.startsWith(subject) ? claim.slice(subject.length).replace(/^は/, "") : claim;
	return /^(?:[一-龯ぁ-んァ-ンー・]{1,30}(?:が入る|がある|からなる))?複合(?:商業)?施設(?:です|である)?。?$/.test(
		label,
	);
}
