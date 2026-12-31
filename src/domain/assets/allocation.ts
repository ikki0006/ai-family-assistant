import { months } from "./funds";
import { shiftMonth } from "./spending";

type Goal = {
	name: string;
	month: string;
	status: { held: number; missing: number; monthly: number | null } | null;
};
type GoalState = { name: string; left: number; held: number; due: number };
type Phase = { from: string; through: string; amounts: number[]; balances: number[] };

// Distribute only future disposable income. Hold a steady pace for the
// earliest deadline, let later goals catch up after earlier ones are funded.
function installment(rows: GoalState[], month: number, capacity: number) {
	let available = capacity;
	return rows.map((row) => {
		const due = Math.max(1, row.due - month + 1);
		const amount = Math.min(available, Math.ceil(row.left / due));
		available -= amount;
		row.left -= amount;
		row.held += amount;
		return amount;
	});
}
function prepare(month: string, goals: Goal[]) {
	const result: GoalState[] = [];
	for (const g of goals) {
		if (!g.status) return;
		if (!g.status.missing) continue;
		const due = months(g.month, month);
		if (due <= 0 || due > 1200) return;
		result.push({ name: g.name, held: g.status.held, left: g.status.missing, due });
	}
	return result.sort((a, b) => a.due - b.due);
}
export function allocate(month: string, goals: Goal[], capacity: number) {
	const rows = prepare(month, goals);
	const last = rows?.at(-1)?.due;
	if (!last || !rows || !Number.isSafeInteger(capacity) || capacity < 0) return;
	const phases: Phase[] = [];
	let total = 0;
	let extra = 0;
	for (const row of rows) {
		total += row.left;
		if (!Number.isSafeInteger(total)) return;
		extra = Math.max(extra, Math.ceil(total / row.due) - capacity);
	}
	if (extra)
		return {
			extra,
			total,
			last,
			shortage: Math.max(0, total - last * capacity),
			phases,
			names: rows.map((r) => r.name),
		};
	for (let i = 1; i <= last; i++) {
		const amounts = installment(rows, i, capacity);
		const balances = rows.map((r) => r.held);
		const at = shiftMonth(month, i);
		const tail = phases.at(-1);
		if (tail?.amounts.every((v, k) => v === amounts[k])) {
			tail.through = at;
			tail.balances = balances;
		} else phases.push({ from: at, through: at, amounts, balances });
	}
	return { extra, total, last, shortage: 0, phases, names: rows.map((r) => r.name) };
}
