import { type Spending, isStatement, shiftMonth, statementId } from "./spending";
function through(rows: Spending[], day: number) {
	let gross = 0;
	let refund = 0;
	let count = 0;
	for (const row of rows)
		for (const item of row.entries) {
			if (Number(item.day.slice(-2)) > day) continue;
			if (item.yen < 0) refund -= item.yen;
			else {
				gross += item.yen;
				count++;
			}
		}
	return { gross, refund, count, net: gross - refund };
}
function sources(rows: Spending[]) {
	return JSON.stringify(rows.map((r) => statementId(r)).sort());
}
export function comparedPeriod(rows: Spending[], month: string, today: string, cutoff?: number) {
	const current = rows.filter(isStatement).filter((r) => r.month === month);
	const previous = rows.filter(isStatement).filter((r) => r.month === shiftMonth(month, -1));
	const partial = current.some((r) => !r.complete);
	if (!current.length) return;
	const end = new Date(Date.parse(`${shiftMonth(month, 1)}-01`) - 86400000).getUTCDate();
	const bound = (n: number) =>
		Math.min(n, new Date(Date.parse(`${month}-01`) - 86400000).getUTCDate());
	const day = partial && today.startsWith(month) ? bound(Number(today.slice(-2))) : 31;
	const now = through(current, day);
	const same = sources(current) === sources(previous) && previous.every((r) => r.complete);
	const prior = same && (!partial || day < 31) ? through(previous, day) : undefined;
	const first = cutoff && cutoff > 0 && cutoff < end ? bound(cutoff) : undefined;
	const earlier =
		!partial && same && first
			? { day: first, now: through(current, first), prior: through(previous, first) }
			: undefined;
	return { day, now, prior, partial, earlier };
}
