import { type Account, type Snapshot, debt, matchesBalance, parts } from "./value";

function local(instant: string) {
	return new Date(Date.parse(instant) + 9 * 3600000);
}
function observation(a: Account, day: string, at: string) {
	const record = a.history.find(
		({ sync }) => sync && sync.observed <= at && local(sync.observed).toISOString().startsWith(day),
	);
	if (!record?.sync || record.sync.version !== a.version || !matchesBalance(a.profile, record.yen))
		return null;
	return { ...record, sync: record.sync };
}
function available(a: Account, record: Snapshot) {
	const allocation = record.yen < 0 || debt(a.profile) ? [] : parts(record, a);
	const unknown = allocation.some((p) => p.liquid === "未確認");
	const yen = allocation
		.filter((p) => p.liquid === "すぐ使える")
		.reduce((sum, p) => sum + BigInt(p.yen), 0n);
	return { unknown, yen, known: allocation.some((p) => p.liquid !== "未確認") };
}
function point(accounts: Account[], day: string, at: string) {
	let net = 0n;
	let ready = 0n;
	let known = false;
	let count = 0;
	let unknown = 0;
	let observed = "";
	let unverified = 0;
	for (const a of accounts) {
		const record = observation(a, day, at);
		if (!record) continue;
		count++;
		net += BigInt(record.yen);
		if (record.sync.observed > observed) observed = record.sync.observed;
		if (!record.sync.updated) unverified++;
		const liquid = available(a, record);
		known ||= liquid.known;
		unknown += Number(liquid.unknown);
		ready += liquid.yen;
	}
	return {
		day,
		count,
		missing: accounts.length - count,
		unknown,
		observed,
		unverified,
		net: count ? String(net) : null,
		ready: known ? String(ready) : null,
	};
}

export function weeklyAssets(rows: Account[], at: string) {
	const accounts = rows.filter((a) => a.linked && a.profile.included);
	if (!accounts.length) return null;
	const date = local(at);
	const sunday = (index: number) =>
		new Date(date.getTime() - (date.getUTCDay() + index * 7) * 86400000).toISOString().slice(0, 10);
	const week = (index: number) => point(accounts, sunday(index), at);
	const current = week(0);
	const previous = week(1);
	const delta =
		!current.missing && !previous.missing && current.net !== null && previous.net !== null
			? String(BigInt(current.net) - BigInt(previous.net))
			: null;
	const points = [current, previous, week(2), week(3)];
	const declining = points.every((p, i) => {
		const newer = points[i - 1];
		return (
			!p.missing &&
			!p.unknown &&
			p.ready !== null &&
			(!newer || (newer.ready !== null && BigInt(p.ready) > BigInt(newer.ready)))
		);
	});
	return {
		current,
		previous,
		count: accounts.length,
		excluded: rows.length - accounts.length,
		delta,
		declining,
	};
}
