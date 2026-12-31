import { formatJst } from "../../core/jst";
import { shiftMonth } from "../../domain/assets/spending";
export type MonthlyTarget = { month: string; view: "spending" | "household" };
export type ReviewContext = {
	at: number;
	detail?: boolean;
	resolvedMonth?: string | null | undefined;
	previous: { text: string; occurredAt: number } | undefined;
};
function period(text: string, at: number) {
	const now = formatJst(at).slice(0, 7);
	const input = text.normalize("NFKC").replace(/\s/g, "");
	const dates = input.match(
		/(?:[12]\d{3}年|今年の?|去年の?|昨年の?)?\d+月|[12]\d{3}[-/]\d{1,2}|先々月|先月|今月|来月|昨年|去年|今年|来年|再来月|[12]\d{3}年/g,
	);
	if (!dates) return;
	const token = dates[0];
	if (dates.length !== 1 || !token) return null;
	if (token === "先々月") return shiftMonth(now, -2);
	if (token === "先月") return shiftMonth(now, -1);
	if (token === "今月") return now;
	const m = /^(?:(\d{4})[年/-]|(今年|去年|昨年)の?)?(\d{1,2})月?$/.exec(token);
	if (!m?.[3] || Number(m[3]) < 1 || Number(m[3]) > 12) return null;
	const year = Number(now.slice(0, 4));
	const prior = m[2] ? m[2] !== "今年" : Number(m[3]) > Number(now.slice(5));
	const value = `${m[1] ?? String(year - Number(prior))}-${m[3].padStart(2, "0")}`;
	return value <= now ? value : null;
}
export function reviewMonth(text: string, ctx?: ReviewContext) {
	const selected = period(text, ctx?.at ?? Date.now());
	if (selected !== undefined) return selected;
	if (ctx?.resolvedMonth !== undefined) return ctx.resolvedMonth;
	if (!ctx?.previous) return ctx?.detail ? null : undefined;
	const prior = period(ctx.previous.text, ctx.previous.occurredAt);
	if (prior !== undefined || !ctx.detail) return prior;
	// The original undated request defaulted to the preceding month in JST.
	return shiftMonth(formatJst(ctx.previous.occurredAt).slice(0, 7), -1);
}

export function targetMonth(text: string, ctx?: ReviewContext) {
	const month = reviewMonth(text, ctx);
	return month === undefined && ctx ? shiftMonth(formatJst(ctx.at).slice(0, 7), -1) : month;
}

export function verifiedMonth(
	rows: { source: string; month: string | null; origin: string | null }[],
	snapshot: { messages: { id: string; role: string; text: string; occurredAt: number }[] },
) {
	// Never pick the last month in a partial or ambiguous set.
	if (rows.length > 40) return null;
	const months = new Map<string, string>();
	for (const row of rows) {
		if (row.month) {
			if (!row.origin) return null;
			months.set(row.month, row.origin);
			continue;
		}
		// Pre-migration reads require an explicit period on the verified original request.
		const prior = snapshot.messages.find((m) => m.id === row.source && m.role === "user");
		if (!prior) return null;
		const month = reviewMonth(prior.text, { at: prior.occurredAt, previous: undefined });
		if (!month) return null;
		months.set(month, prior.id);
	}
	const [first] = months;
	return first && months.size === 1 ? { month: first[0], origin: first[1] } : null;
}
