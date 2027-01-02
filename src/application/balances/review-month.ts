import { period } from "../../domain/threads/period";
export { adjacentMonths } from "../../domain/threads/period";
import { formatJst } from "../../core/jst";
import { shiftMonth } from "../../domain/assets/spending";
export type MonthlyTarget = { month: string; view: "spending" | "household" };
export type ReviewContext = {
	requested?: string | null | undefined;
	at: number;
	check?: Checked;
	compare?: boolean;
	periodTotal?: boolean;
	detail?: boolean;
	factsOnly?: boolean;
	observedAt?: number | undefined;
	resolvedMonth?: string | null | undefined;
};
export function reviewMonth(text: string, ctx?: ReviewContext) {
	const selected = ctx && "requested" in ctx ? ctx.requested : period(text, ctx?.at ?? Date.now());
	if (selected !== undefined) return selected;
	if (ctx?.resolvedMonth !== undefined) return ctx.resolvedMonth;
	return ctx?.detail ? null : undefined;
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
		const month = reviewMonth(prior.text, { at: prior.occurredAt });
		if (!month) return null;
		months.set(month, prior.id);
	}
	const [first] = months;
	return first && months.size === 1 ? { month: first[0], origin: first[1] } : null;
}

export type Checked = (status: "verified" | "mismatch" | "incomplete") => void;
// Reissue only a mismatched read. I/O failures and empty rows are not evidence
// for another attempt. Nothing from a mismatched result may reach a generator.
export async function checkedRead<T>(
	read: () => Promise<T>,
	matches: (value: T) => boolean,
	check?: Checked,
): Promise<T> {
	for (let attempt = 0; attempt < 2; attempt++) {
		const value = await read();
		if (matches(value)) {
			check?.("verified");
			return value;
		}
		check?.("mismatch");
	}
	throw Error("Unverified result");
}
