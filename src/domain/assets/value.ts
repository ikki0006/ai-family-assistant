export const categories = [
	"未分類",
	"預貯金",
	"現金",
	"投資信託",
	"株式",
	"その他の投資",
	"不動産",
	"保険",
	"暗号資産",
	"借入",
	"カード未払",
] as const;
export const plans = [
	"未確認",
	"通常",
	"NISA",
	"企業型DC",
	"iDeCo",
	"米国401(k)",
	"その他",
] as const;
export const liquidity = [
	"未確認",
	"すぐ使える",
	"売却・出金が必要",
	"引き出し制限あり",
	"換金に時間がかかる",
	"対象外",
] as const;
export type Label = {
	category: (typeof categories)[number];
	plan: (typeof plans)[number];
	liquid: (typeof liquidity)[number];
};
export type Profile = Label & { bank: string; holder: string; included: boolean };
export type Part = Label & { yen: number };
export type Quote = { usd: string; rate: string; at: string };
export type Details = { parts: Part[]; fx: Quote | null };
export type Snapshot = {
	sync?: { observed: string; updated: string | null; version: number | null };
	seq: number;
	yen: number;
	at: string;
	details: Details | null;
};
export type Account = {
	linked?: boolean;
	id: string;
	name: string;
	profile: Profile;
	version: number;
	head: number;
	history: Snapshot[];
};
export type Target = { id: string; version: number; head: number };
export type Entry = Target & { key: string; at: string; yen: number; details: Details };

export function debt(label: Label) {
	return label.category === "借入" || label.category === "カード未払";
}
export function matchesBalance(profile: Profile, yen: number) {
	return profile.category === "未分類" || yen === 0 || debt(profile) === yen < 0;
}
export function validLabel(label: Label) {
	if (debt(label)) return label.liquid === "対象外" && label.plan === "通常";
	if (pension(label)) return label.liquid === "引き出し制限あり";
	return label.liquid !== "対象外";
}
function fixed(value: string, precision: number) {
	const [whole, fraction = ""] = value.split(".");
	return BigInt(whole + fraction.padEnd(precision, "0"));
}
export function converted(fx: Quote) {
	const product = fixed(fx.usd, 2) * fixed(fx.rate, 6);
	return (product + 50000000n) / 100000000n;
}
export function pension(label: Label) {
	return ["企業型DC", "iDeCo", "米国401(k)"].includes(label.plan);
}
function invalidPart(p: Part, profile: Profile) {
	if (!validLabel(p) || debt(p) !== debt(profile)) return true;
	if (pension(profile) && p.plan !== profile.plan) return true;
	return debt(profile) ? p.yen > 0 : p.yen < 0;
}
export function validEntry(
	{ details: { parts, fx }, yen, at }: Entry,
	profile: Profile,
	now: number,
) {
	const negative = debt(profile);
	if (Date.parse(at) > now || (!negative && yen < 0) || (negative && yen > 0)) return false;
	if (fx && (Date.parse(fx.at) > now || converted(fx) !== BigInt(Math.abs(yen)))) return false;
	if (parts.some((p) => invalidPart(p, profile))) return false;
	return parts.reduce((sum, p) => sum + BigInt(p.yen), 0n) === BigInt(yen);
}

export function parts(record: Snapshot, a: Account): Part[] {
	if (
		!record.details &&
		record.sync?.version === a.version &&
		a.profile.category !== "未分類" &&
		validLabel(a.profile)
	) {
		const { category, plan, liquid } = a.profile;
		const ready = category === "預貯金" || category === "現金";
		return [
			{
				category,
				plan,
				liquid: liquid === "すぐ使える" && !ready ? "未確認" : liquid,
				yen: record.yen,
			},
		];
	}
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
