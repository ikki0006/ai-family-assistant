import type { AssetSettings, Period } from "./assets";

type Point = Pick<Period, "month" | "net" | "complete">;
export function monthIndex(month: string) {
	return Number(month.slice(0, 4)) * 12 + Number(month.slice(5)) - 1;
}
function dateAfter(index: number) {
	return `${Math.floor(index / 12)}年${(index % 12) + 1}月`;
}
function ceil(amount: bigint, divisor: bigint) {
	return (amount + divisor - 1n) / divisor;
}

// Only compare consecutive, fully verified snapshots. The slope is a change in
// net assets, including deposits and withdrawals, not an investment return.
export function forecast(rows: Point[], goal: AssetSettings["goal"]) {
	const now = rows[0];
	if (!goal || !now?.complete || now.net === null) return null;
	const start = monthIndex(now.month);
	const months = monthIndex(goal.month) - start;
	const current = BigInt(now.net);
	const target = BigInt(goal.yen);
	if (months <= 0 || current >= target) return null;
	const required = ceil(target - current, BigInt(months));
	let before = current;
	let intervals = 0;
	for (const point of rows.slice(1, 7)) {
		if (!point.complete || point.net === null || monthIndex(point.month) !== start - intervals - 1)
			break;
		before = BigInt(point.net);
		intervals++;
	}
	if (intervals < 2) return { required, estimate: null };
	const change = current - before;
	const span = BigInt(intervals);
	const projected = current + (change * BigInt(months)) / span;
	const eta = change > 0n ? ceil((target - current) * span, change) : null;
	return {
		required,
		estimate: {
			current,
			target,
			projected,
			intervals,
			monthly: change / span,
			reached: eta !== null && eta <= BigInt(months) ? dateAfter(start + Number(eta)) : null,
		},
	};
}
