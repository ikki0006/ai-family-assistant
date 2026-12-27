import { type Account, type Part, type Snapshot, debt, matchesBalance, pension } from "./value";
type Bucket = Map<string, bigint>;
function add(bucket: Bucket, label: string, yen: number) {
	bucket.set(label, (bucket.get(label) ?? 0n) + BigInt(yen));
}
function breakdown(bucket: Bucket) {
	return [...bucket].map(([name, value]) => ({ name, yen: String(value) }));
}
function jst(value: string) {
	return new Date(Date.parse(value) + 9 * 3600000);
}
function parts(record: Snapshot, a: Account): Part[] {
	if (a.profile && pension(a.profile)) {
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
		if (!item || !a.profile || mismatch(a, item)) continue;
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
	return !account.profile || !matchesBalance(account.profile, item.yen);
}
function month(accounts: Account[], key: string) {
	let net = 0n;
	let count = 0;
	let confirmed = 0;
	for (const account of accounts) {
		const item = account.history.find((r) => jst(r.at).toISOString().slice(0, 7) <= key);
		if (!item || mismatch(account, item)) continue;
		net += BigInt(item.yen);
		count++;
		if (jst(item.at).toISOString().startsWith(key)) confirmed++;
	}
	return {
		month: key,
		net: count ? String(net) : null,
		confirmed,
		complete: count > 0 && confirmed === accounts.length,
	};
}
export function summarize(rows: Account[], at: string) {
	const accounts = rows.filter((a) => a.profile?.included);
	const now = jst(at);
	const trend = Array.from({ length: 12 }, (_, i) => {
		const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
		return month(accounts, date.toISOString().slice(0, 7));
	});
	const [latest, prior] = trend;
	const delta =
		latest?.complete && prior?.complete
			? String(BigInt(latest.net ?? 0) - BigInt(prior.net ?? 0))
			: null;
	const invalid = accounts
		.filter((a) => a.history[0] && mismatch(a, a.history[0]))
		.map((a) => a.id);
	return { invalid, ...current(accounts), count: accounts.length, trend, delta };
}
