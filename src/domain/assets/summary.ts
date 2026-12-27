import { type Account, type Part, type Snapshot, debt, matchesBalance, pension } from "./value";
type Bucket = Map<string, bigint>;
function add(bucket: Bucket, label: string, yen: number) {
	bucket.set(label, (bucket.get(label) ?? 0n) + BigInt(yen));
}
function breakdown(bucket: Bucket) {
	return [...bucket].map(([name, value]) => ({ name, yen: String(value) }));
}
export type AssetSettings = {
	version: number;
	goal: { yen: number; month: string } | null;
	report: boolean;
};
function jst(value: string) {
	return new Date(Date.parse(value) + 9 * 3600000);
}
function parts(record: Snapshot, a: Account): Part[] {
	if (pension(a.profile)) {
		const plan = a.profile.plan;
		return (record.details?.parts ?? [{ category: "未分類" as const, yen: record.yen }]).map(
			(p) => ({ ...p, plan, liquid: "引き出し制限あり" }),
		);
	}
	return (
		record.details?.parts ?? [
			{ category: "未分類", plan: "未確認", liquid: "未確認", yen: record.yen },
		]
	);
}
function current(accounts: Account[]) {
	const category: Bucket = new Map();
	const plan: Bucket = new Map();
	const liquid: Bucket = new Map();
	const holder: Bucket = new Map();
	let total = 0n;
	let liability = 0n;
	for (const a of accounts) {
		const item = a.history[0];
		if (!item || mismatch(a, item)) continue;
		add(holder, a.profile.holder || "名義未設定", item.yen);
		if (item.yen < 0) {
			liability -= BigInt(item.yen);
			continue;
		}
		if (debt(a.profile)) continue;
		total += BigInt(item.yen);
		for (const part of parts(item, a)) {
			add(category, part.category, part.yen);
			add(plan, part.plan, part.yen);
			add(liquid, part.liquid, part.yen);
		}
	}
	const ready = liquid.get("すぐ使える");
	return {
		total: String(total),
		liability: String(liability),
		ready:
			liquid.size === 0 || (liquid.size === 1 && liquid.has("未確認")) ? null : String(ready ?? 0n),
		category: breakdown(category),
		plan: breakdown(plan),
		liquid: breakdown(liquid),
		holder: breakdown(holder),
	};
}
function mismatch(account: Account, item: Snapshot) {
	return !matchesBalance(account.profile, item.yen);
}
function month(accounts: Account[], key: string) {
	let net = 0n;
	let count = 0;
	let confirmed = 0;
	const category: Bucket = new Map();
	const balances: { id: string; yen: string; confirmed: boolean }[] = [];
	for (const account of accounts) {
		const item = account.history.find((r) => jst(r.at).toISOString().slice(0, 7) <= key);
		if (!item || mismatch(account, item)) continue;
		net += BigInt(item.yen);
		count++;
		const verified = jst(item.at).toISOString().startsWith(key);
		if (verified) confirmed++;
		balances.push({ id: account.id, yen: String(item.yen), confirmed: verified });
		if (item.yen < 0 || debt(account.profile)) continue;
		for (const part of parts(item, account)) add(category, part.category, part.yen);
	}
	return {
		month: key,
		category: breakdown(category),
		balances,
		net: count ? String(net) : null,
		confirmed,
		complete: count > 0 && confirmed === accounts.length,
	};
}
type Month = ReturnType<typeof month>;
export function monthlyDelta(current?: Month, previous?: Month) {
	if (!current?.complete || !previous?.complete || current.net === null || previous.net === null)
		return null;
	return String(BigInt(current.net) - BigInt(previous.net));
}
export function goalProgress(goal: AssetSettings["goal"], latest: Month | undefined) {
	if (!goal || !latest?.complete || latest.net === null) return null;
	const net = BigInt(latest.net);
	const target = BigInt(goal.yen);
	return {
		remaining: String(net >= target ? 0n : target - net),
		percent: String((net * 100n) / target),
	};
}
export function summarize(rows: Account[], at: string) {
	const accounts = rows.filter((a) => a.profile.included);
	const now = jst(at);
	const trend = Array.from({ length: 12 }, (_, i) => {
		const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
		return month(accounts, date.toISOString().slice(0, 7));
	});
	// Annual points are year-end snapshots, never sums of monthly balances.
	const annual = [...trend.slice(0, 1)];
	for (let i = 1; i < 5; i++) {
		const key = `${now.getUTCFullYear() - i}-12`;
		annual.push(trend.find((row) => row.month === key) ?? month(accounts, key));
	}
	const [latest, prior] = trend;
	const delta = monthlyDelta(latest, prior);
	const invalid = accounts
		.filter((a) => a.history[0] && mismatch(a, a.history[0]))
		.map((a) => a.id);
	const pending = accounts
		.filter(
			(a) =>
				!a.history[0] ||
				invalid.includes(a.id) ||
				!jst(a.history[0].at)
					.toISOString()
					.startsWith(latest?.month ?? ""),
		)
		.map((a) => a.name);
	return { pending, invalid, ...current(accounts), count: accounts.length, trend, annual, delta };
}
