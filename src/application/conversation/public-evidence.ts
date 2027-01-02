import type { SearchResult } from "../ports/web-search";

// Only use the sources that fit the final model request. The subject comes from
// the selected public candidate, never from generated answer text.
export type PublicEvidence =
	| { unavailable: string; subject?: string }
	| {
			subject: string;
			at: string;
			url: string | undefined;
			fact?: string;
			mixed?: true;
			activities?: string[];
	  };

export function publicEvidence(
	subject: string,
	at: string,
	sources: SearchResult[],
	raw: string,
): PublicEvidence {
	const match = (r: SearchResult) => matchesSubject(subject, r);
	const origin = sources.find(match);
	const fallback = { subject, at, url: origin?.url };
	const mixed = sources.filter(match).map((r) => mixedFacility(r.content, subject));
	if (mixed.some(Boolean)) return mixed.every(Boolean) ? { ...fallback, mixed: true } : fallback;
	try {
		const { source, fact, activities } = JSON.parse(
			raw.trim().replace(/^```(?:json)?\s*|\s*```$/gu, ""),
		);
		const row = Number.isInteger(source) ? sources[source] : undefined;
		if (!row || !match(row) || disputed(row.content)) return fallback;
		if (activities !== undefined) {
			const labels = verifiedActivities(activities, row.content);
			if (fact !== undefined || !labels || sources.filter(match).some((s) => disputed(s.content)))
				return fallback;
			return { subject, at, url: row.url, activities: labels };
		}
		if (typeof fact !== "string" || !fact.trim() || fact.length > 60 || !row.content.includes(fact))
			return fallback;
		return { subject, at, url: row.url, fact };
	} catch {
		return fallback;
	}
}

function disputed(content: string) {
	return /複合|テナント|ではな|じゃな|でない|ない|ありません|除く|別の|隣|向かい|近く|かつて|閉(?:店|業)(?!時)|跡地|他の|以外|終了|休止/.test(
		content,
	);
}

// Only display business labels from the same affirmative source. Never
// interpolate free-form page text or turn alternative activities into purchases.
function verifiedActivities(raw: unknown, content: string): string[] | undefined {
	if (!Array.isArray(raw) || raw.length < 2 || raw.length > 3 || new Set(raw).size !== raw.length)
		return;
	if (!raw.every((label: unknown) => typeof label === "string" && activities.has(label))) return;
	const parts = content.split(/[、。・とやも\s]/u);
	const indices = new Set(raw.map((label) => parts.findIndex((s) => s.includes(label))));
	if (indices.size !== raw.length || indices.has(-1)) return;
	return raw;
}
const activities = new Set([
	"体験",
	"販売",
	"修理",
	"レンタル",
	"飲食",
	"宿泊",
	"貸出",
	"買取",
	"製造",
	"教室",
	"展示",
	"施術",
	"相談",
	"配送",
	"体験教室",
	"物販",
	"サービス",
]);

function mixedFacility(content: string, subject: string) {
	const claim = content.normalize("NFKC").trim();
	if (/では|じゃな|ない|ありません|除く|別の|隣|向かい|近く|かつて|閉|跡地|他の|以外/.test(claim))
		return false;
	const label = claim.startsWith(subject) ? claim.slice(subject.length).replace(/^は/, "") : claim;
	return /^(?:[一-龯ぁ-んァ-ンー・]{1,30}(?:が入る|がある|からなる))?複合(?:商業)?施設(?:です|である)?。?$/.test(
		label,
	);
}
export function matchesSubject(subject: string, r: SearchResult) {
	return (
		r.url.length <= 300 &&
		/^https?:\/\/\S+$/u.test(r.url) &&
		[r.title, r.content].some((s) =>
			s
				.normalize("NFKC")
				.split(/[|:「」【】()、。]/u)
				.some((field) => field.trim() === subject || field.trim().startsWith(`${subject} `)),
		)
	);
}
