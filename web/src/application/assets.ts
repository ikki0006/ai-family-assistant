export type Label = { category: string; plan: string; liquid: string };
export type Profile = Label & { bank: string; holder: string; included: boolean };
export type Part = Label & { yen: number };
export type Quote = { usd: string; rate: string; at: string };
export type Details = { parts: Part[]; fx: Quote | null };
export type Snapshot = { seq: number; yen: number; at: string; details: Details | null };
export type Target = { id: string; version: number; head: number };
export type Account = Target & {
	name: string;
	profile: Profile;
	history: Snapshot[];
};
export type Bucket = { name: string; yen: string }[];
export type Period = {
	month: string;
	net: string | null;
	complete: boolean;
	confirmed: number;
	category: Bucket;
	balances: { id: string; yen: string; confirmed: boolean }[];
};
export type Summary = {
	invalid: string[];
	count: number;
	total: string;
	liability: string;
	ready: string | null;
	delta: string | null;
	trend: Period[];
	annual: Period[];
	category: Bucket;
	plan: Bucket;
	liquid: Bucket;
	holder: Bucket;
};
export type AssetSettings = {
	version: number;
	goal: { month: string; yen: number } | null;
	report: boolean;
};
export type Portfolio = {
	settings: AssetSettings;
	progress: { percent: string; remaining: string } | null;
	viewer: string;
	summary: Summary;
	accounts: Account[];
	categories: string[];
	plans: string[];
	liquidity: string[];
};
export type Entry = Target & {
	type: "record";
	key: string;
	at: string;
	yen: number;
	details: Details;
};
export type Change =
	| ({ type: "settings" } & AssetSettings)
	| Entry
	| { type: "create"; name: string; id: string; profile: Profile }
	| ({ type: "profile"; profile: Profile } & Target);
export interface AssetApi {
	load(): Promise<Portfolio>;
	change(value: Change): Promise<void>;
}
export function target({ id, version, head }: Target) {
	return { id, version, head };
}
export function isDebt(label: Label) {
	return ["借入", "カード未払"].includes(label.category);
}
export const unknown: Label = { category: "未分類", plan: "未確認", liquid: "未確認" };
export function clean(s: string) {
	const v = s
		.normalize("NFKC")
		.trim()
		.replace(/^¥|円$/g, "")
		.trim();
	return /^\d{1,3}(,\d{3})+(\.\d+)?$/.test(v) ? v.replaceAll(",", "") : v;
}
export function amount(raw: string) {
	const value = clean(raw);
	if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)))
		throw Error("整数の金額を入力してください。");
	return Number(value);
}
export function exchange(usd: string, rate: string) {
	if (
		!/^\d{1,15}(\.\d{1,2})?$/.test(usd) ||
		!/^\d{1,6}(\.\d{1,6})?$/.test(rate) ||
		Number(rate) <= 0
	)
		throw Error("米ドルは小数2桁、レートは6桁まで入力できます。");
	const scaled = (s: string, n: number) =>
		BigInt(s.split(".")[0] + (s.split(".")[1] ?? "").padEnd(n, "0"));
	return Number((scaled(usd, 2) * scaled(rate, 6) + 50000000n) / 100000000n);
}
export function defaultPart(profile: Profile): Label {
	return ["企業型DC", "iDeCo", "米国401(k)"].includes(profile.plan)
		? { ...unknown, plan: profile.plan, liquid: "引き出し制限あり" }
		: unknown;
}
export function allocation(profile: Profile, rows: (Label & { raw: string })[], total: number) {
	const sign = isDebt(profile) ? -1 : 1;
	if (!rows.length) {
		const { category, plan, liquid } = profile;
		return [{ category, plan, liquid, yen: sign * total }];
	}
	const parts = rows.map(({ raw, ...label }) => ({ ...label, yen: amount(raw) }));
	const difference = total - parts.reduce((a, r) => a + r.yen, 0);
	if (difference < 0) throw Error("内訳が総額を超えています。");
	if (difference > 0) parts.push({ ...defaultPart(profile), yen: difference });
	return parts;
}

export function reusable(profile: Profile, last: Snapshot) {
	if (last.yen !== 0 && last.yen < 0 !== isDebt(profile)) return false;
	if (!last.details) return true;
	if (last.details.fx) return false;
	const plan = defaultPart(profile).plan;
	return last.details.parts.every(
		(p) => isDebt(p) === isDebt(profile) && (plan === "未確認" || p.plan === plan),
	);
}

// Largest remainders keep the displayed tenths of a percent at exactly 100%.
export function allocationShares(items: Bucket) {
	const total = items.reduce((sum, item) => sum + BigInt(item.yen), 0n);
	const shares = new Map<string, number>();
	if (total <= 0n) return shares;
	const ranked = items.map(({ name, yen }) => ({ name, scaled: BigInt(yen) * 1000n }));
	ranked.sort((a, b) => Number((b.scaled % total) - (a.scaled % total)));
	const extra = 1000 - ranked.reduce((sum, row) => sum + Number(row.scaled / total), 0);
	ranked.forEach(({ name, scaled }, i) =>
		shares.set(name, (Number(scaled / total) + Number(i < extra)) / 10),
	);
	return shares;
}
