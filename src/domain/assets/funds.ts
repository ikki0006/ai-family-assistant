import { type Account, type Target, parts } from "./value";
type Share = { id: string; yen: number };
type Goal = { id: string; name: string; yen: number; month: string; shares: Share[] };
export type Fund = Goal & { start: string; initial: number; confirmed: string; closed: boolean };
export type Funds = { version: number; goals: Fund[] };
export type FundEdit = {
	type: "fund";
	version: number;
	asOf: string;
	goal: Goal;
	close: boolean;
	targets: Target[];
	others?: { id: string; shares: Share[] }[] | undefined;
};

export function months(end: string, start: string) {
	return (
		(Number(end.slice(0, 4)) - Number(start.slice(0, 4))) * 12 +
		Number(end.slice(5)) -
		Number(start.slice(5))
	);
}
function total(rows: Share[]) {
	return rows.reduce((n, s) => n + s.yen, 0);
}
function balances(funds: Funds) {
	const used = new Map<string, number>();
	for (const goal of funds.goals)
		for (const s of goal.shares) used.set(s.id, (used.get(s.id) ?? 0) + s.yen);
	return used;
}
function deposit(a: Account) {
	const r = a.history[0];
	if (
		!r ||
		!a.profile.included ||
		a.profile.category !== "預貯金" ||
		a.profile.liquid !== "すぐ使える" ||
		r.yen < 0 ||
		r.details?.fx
	)
		return false;
	const labels = parts(r, a);
	return (
		labels.length > 0 && labels.every((p) => p.category === "預貯金" && p.liquid === "すぐ使える")
	);
}
function fresh(a: Account, month: string) {
	const r = a.history[0];
	if (!r || (r.sync && !r.sync.updated)) return false;
	return new Date(Date.parse(r.sync?.updated ?? r.at) + 9 * 3600000)
		.toISOString()
		.startsWith(month);
}
function sources(funds: Funds, accounts: Account[], month: string) {
	const used = balances(funds);
	return accounts
		.filter((a) => deposit(a) || used.has(a.id))
		.map((a) => {
			const reserved = used.get(a.id) ?? 0;
			const ready = deposit(a) && fresh(a, month);
			const free = ready ? (a.history[0]?.yen ?? 0) - reserved : null;
			return { id: a.id, free, reserved };
		});
}
export function progress(g: Fund, month: string) {
	const held = total(g.shares);
	const missing = g.yen - held;
	const left = months(g.month, month);
	const span = months(g.month, g.start);
	const planned =
		span <= 0 || left <= 0
			? g.yen
			: g.initial +
				Number((BigInt(g.yen - g.initial) * BigInt(Math.max(0, span - left))) / BigInt(span));
	const monthly =
		missing === 0
			? 0
			: left <= 0
				? null
				: Number((BigInt(missing) + BigInt(left - 1)) / BigInt(left));
	return { held, missing, planned, monthly };
}
export function fundView(funds: Funds, accounts: Account[], month: string) {
	const deposits = sources(funds, accounts, month);
	const verified = new Set(deposits.filter((d) => d.free !== null && d.free >= 0).map((d) => d.id));
	const goals = funds.goals
		.filter((g) => !g.closed)
		.map((g) => {
			const valid = g.shares.every((s) => verified.has(s.id)) && g.confirmed === month;
			return { ...g, status: valid ? progress(g, month) : null };
		});
	const monthly = goals.every((g) => g.status)
		? String(goals.reduce((n, g) => n + BigInt(g.status?.monthly ?? 0), 0n))
		: null;
	return { version: funds.version, month, goals, deposits, monthly };
}

function splitValid(g: Goal) {
	return new Set(g.shares.map((s) => s.id)).size === g.shares.length && total(g.shares) <= g.yen;
}
function rebuild(funds: Funds, { goal: g, close, asOf, others = [] }: FundEdit) {
	const old = funds.goals.find((f) => f.id === g.id);
	if (old?.closed || (close && (!old || g.shares.length > 0)) || !splitValid(g)) return null;
	const keep = old && old.month === g.month && old.yen === g.yen;
	const updated = {
		...g,
		confirmed: asOf,
		closed: close,
		start: keep ? old.start : asOf,
		initial: keep ? old.initial : total(g.shares),
	};
	const goals = [updated];
	for (const patch of others) {
		const item = funds.goals.find((f) => f.id === patch.id && !f.closed);
		if (!item || goals.some((x) => x.id === patch.id)) return null;
		const next = { ...item, shares: patch.shares, confirmed: asOf };
		if (!splitValid(next)) return null;
		goals.push(next);
	}
	return goals;
}
export function revise(funds: Funds, edit: FundEdit, accounts: Account[]): Fund[] | null {
	const changes = rebuild(funds, edit);
	if (!changes) return null;
	const goals = [...funds.goals.filter((f) => !changes.some((g) => g.id === f.id)), ...changes];
	const deposits = sources({ version: funds.version, goals }, accounts, edit.asOf);
	const verified = new Set(deposits.filter((d) => d.free !== null && d.free >= 0).map((d) => d.id));
	for (const change of changes) {
		if (!change.shares.every((s) => verified.has(s.id))) return null;
	}
	return goals;
}
