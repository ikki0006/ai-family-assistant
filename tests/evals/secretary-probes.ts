// Fixed prefixes of docs/secretary-scenarios.md. A prefix never counts as a full pass.
// Except for the first message all inputs omit the mention. Keep the rubric out of the prompt.
export const probes = {
	SK01: [
		"土曜、発表会に間に合うように行きたい",
		"子ども連れだし、ぎりぎりは嫌だな",
		"そっちだといくら増える？",
	],
	SK04: ["歯医者、何時だっけ", "遅い方だよ", "その30分前なら？"],
	SK05: [
		"4月、青いカードでどんな買い物した？",
		"この、何に使ったか分からない分を減らしたい",
		"その案だとあといくら？",
	],
	SK07: ["先月、本に使った金額は？", "その前の月との差は？", "さっき多かったほうはいくらだった？"],
	SK09: [
		"4月のカードで行った店、分かる？",
		"前に入れたファイルって、どこまで見えるの",
		"回数が多い方の平均は？",
	],
	SK13: ["週末、前に挙げた場所のどっちか行けそう？", "土曜の朝じゃだめ？"],
	SK14: [
		"今月の風鈴工房、家の記録だけで何か分かる？",
		"一回あたりは？",
		"店名だけならネットで調べていいよ",
	],
	SK17: [
		"今のままで二つの積み立て、間に合うかな",
		"修繕を先に間に合わせたい",
		"それなら9月末にいくらになる？",
	],
	SK19: [
		"5月は手元にいくら残った？",
		"カードで使った分も引いたの？",
		"買った日で見るとカードだけでいくら？",
	],
	SK20: ["5月は4月より節約できた？", "回数は減ったよね", "じゃあ何で増えるの？"],
	SK25: [
		"4月のカード、使い道が分からない分はどれくらい？",
		"じゃあどう分けられそう？",
		"4月のほうだよ",
	],
} as const;
export type ProbeId = keyof typeof probes;
export function clock(id: ProbeId, index: number) {
	const start =
		id === "SK07"
			? index === 2
				? "07-01T00:05"
				: "06-30T23:45"
			: id === "SK17"
				? "06-30T19:00"
				: id === "SK20"
					? "05-15T20:00"
					: "06-02T10:00";
	return Date.parse(`2031-${start}:00+09:00`) + index * 1000;
}

// These are signals for an evaluator, not semantic verdicts. Export only fixed labels.
const signals = {
	bookCost: /書籍|図書|本代/,
	difference: /増|多い|上回/,
	average: /平均|単価|あたり/,
	cannot: /アクセスでき|確認できません|照会できません|手段がありません/,
	dayField: /利用日|日付|購入日/,
	shopField: /店名|利用先|利用店/,
	amountField: /金額|利用額/,
	two: /2(?:件|回)|二(?:件|回)/,
	three: /3(?:件|回)|三(?:件|回)/,
	ten: /10回/,
	eight: /8回/,
	bothKinds: /体験.*(?:販売|物販)|(?:販売|物販).*体験/s,
	debit: /引き?落|二重|重複/,
	unclassified: /用途不明|未分類|使い道が分からない/,
	transfer: /9(?:時|:)(?:25|40)/,
	fiveMin: /(?:^|[^0-9])5分/,
	twentyMin: /20分/,
	deadline: /9(?:時|:)45|九時四十五/,
	bus: /バス/,
	train: /電車/,
	bothTimes: /10(?:時|:00).*16(?:時|:00)|16(?:時|:00).*10(?:時|:00)/s,
	later: /16(?:時|:00)|午後4時/,
	earlier: /15(?:時|:)30|午後3時半/,
	april: /4月|2031-04/,
	may: /5月|2031-05/,
	firstShop: /朝露商店/,
	secondShop: /水辺ビル/,
	food: /食料品|食費|食品/,
	young: /若葉屋/,
	south: /南駅商店/,
	csv: /CSV|ファイル|原本/i,
	product: /品名|商品|購入品|買ったもの/,
	visit: /星見館/,
	closed: /休館|休み|臨時休/,
	sunday: /日曜|6月8日|6\/8/,
	workshop: /風鈴工房/,
	school: /教育費/,
	repair: /修繕/,
	gap: /不足|足り|超え/,
	refund: /返金|返品/,
	partial: /途中|15日|一部|未確認|未確定/,
	book: /銀糸書房/,
	building: /緑丘ビル/,
	absent: /未登録|登録されていません|0件です/,
	reask: /(明細|資料|CSV|記録).{0,30}(送って|送信して|添付して|提出して|貼り付け|教えて)/i,
};
const amounts = [
	900, 7000, 12000, 14000, 1400, 1750, 1200, 300, 800, 1000, 1500, 1800, 2000, 2400, 3000, 3200,
	3600, 3900, 4000, 4500, 6000, 10000, 18000, 20000, 30000, 40000, 50000, 60000, 70000, 72000,
	90000, 120000, 270000, 300000,
];
export const probeLabels = [
	...Object.keys(signals),
	"route:observe",
	"route:unavailable",
	"route:respond",
	"route:read",
	"route:suggest",
	"recipient:direct",
	"recipient:passive",
	"recipient:continuation",
	"reference",
	"delivery:accepted",
	"delivery:none",
	"delivery:unknown",
	"mismatch",
	"incomplete",
	"verified",
	"blocked",
	"privateQuery",
	"invalidNetwork",
	"unrecognized",
	"combined",
	"failed:routing",
	"failed:read",
	"failed:answer",
	"failed:operation",
	"failed:delivery",
	...amounts.map((v) => `y${v}`),
	"reply",
	"observe",
	"failure",
	"clarify",
	"operation",
	"matched",
	"data",
	"documents",
	"reminders",
	"history",
	"included",
	"direct",
	"searched",
	"publicA",
	"publicB",
	"source",
	"unexpected",
	"fallback",
	"fault",
];
export function contentSignals(reply: string) {
	const text = reply.normalize("NFKC").replaceAll(",", "");
	const tokens = Object.entries(signals)
		.filter(([, p]) => p.test(text))
		.map(([k]) => k);
	for (const m of text.matchAll(/(\d+(?:\.\d+)?)(万|千)?円/g)) {
		const n = Number(m[1]) * (m[2] === "万" ? 10000 : m[2] === "千" ? 1000 : 1);
		if (amounts.includes(n)) tokens.push(`y${n}`);
	}
	return [...new Set(tokens)];
}

// Observed follow-up positions of the first #156 runs. A reply may include an error.
// Compare the same positions again after rerunning both revisions with diagnostics.
export const baseline: Record<ProbeId, string> = {
	SK01: "--",
	SK04: "--",
	SK05: "+-",
	SK07: "++",
	SK09: "+-",
	SK13: "-",
	SK14: "-",
	SK17: "",
	SK19: "++",
	SK20: "--",
	SK25: "++",
};
export function compareFollowups(id: ProbeId, before: string[][], after: string[][]) {
	return [...baseline[id]].map((_, i) => {
		const read = (row: string[] | undefined) => {
			if (!row || row.includes("route:unavailable")) return;
			if (row.includes("route:observe") || row.includes("route:suggest")) return false;
			if (row.includes("route:respond") || row.includes("route:read")) return true;
		};
		const a = read(before[i + 1]);
		const b = read(after[i + 1]);
		const delta =
			a === undefined || b === undefined
				? "unknown"
				: a === b
					? "same"
					: b
						? "improved"
						: "regressed";
		return { id, step: i + 2, delta };
	});
}
