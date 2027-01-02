import { monthIndex, project } from "../../../shared/life-plan";

import { formatJst } from "../../core/jst";
import { allocate } from "../../domain/assets/allocation";
import { spendingReview } from "../../domain/assets/review";
import { frequencyBreakdown, shiftMonth } from "../../domain/assets/spending";
import type { AssetPanel, CardReview } from "../ports/assets";
import { money } from "./line-input";
import { adjacentMonths, checkedRead } from "./review-month";
import { type ReviewContext, reviewMonth, targetMonth } from "./review-month";

export const questions = [
	"allocation",
	"household",
	"spending",
	"capacity",
	"plan",
	"expense",
	"extra",
] as const;
type Data = Awaited<ReturnType<AssetPanel["review"]>>;
type Funds = Data["funds"];
const yen = (value: number | string | bigint) => `${BigInt(value).toLocaleString("ja-JP")}円`;
export function householdAnswer(
	{ household, funds }: Pick<Data, "household" | "funds">,
	target = shiftMonth(funds.month, -1),
) {
	const last = household.find((r) => r.month === target);
	const label = target === shiftMonth(funds.month, -1) ? "先月" : target;
	if (last?.draft?.needsReview) {
		const d = last.draft;
		return `${label}は未分類${d.unresolved}件（入金${yen(d.unknownIn)}、出金${yen(d.unknownOut)}）があるため収支は未確定です。Webの家計で金額を確認してください。`;
	}
	if (!last?.result || last.income === null || last.consumption === null)
		return `${label}の収支はまだ分かりません。連携口座の同期後に集計します。`;
	const { savings, rate } = last.result;
	const room =
		last.available === null
			? "元本返済額も教えてください。"
			: `元本返済後の積立余力は月${yen(last.available)}です。`;
	return [
		`${last.draft ? "連携口座から自動集計。" : ""}手取り${yen(last.income)}、消費支出${yen(last.consumption)}。\n${label}の家計収支は${yen(savings)}です。`,
		rate === null ? "" : `貯蓄率は${rate}%です。`,
		room,
		last.difference == null ? "" : `積立目安との差は${yen(last.difference)}です。`,
	].join("");
}
function expenseMonth(text: string, month: string) {
	const dates = text.match(
		/(?<!\d)(?:[12]\d{3}年|今年の?|来年の?)?(?:1[0-2]|0?[1-9])月|今年|来年|今月|来月/g,
	);
	if (dates?.length !== 1) return;
	const date = dates[0];
	if (date === "今月") return month;
	if (date === "来月") return shiftMonth(month, 1);
	if (date === "今年" || date === "来年")
		return `${Number(month.slice(0, 4)) + (date === "来年" ? 1 : 0)}-12`;
	const m = /^(?:([12]\d{3})年)?(\d+)月$/.exec(
		(date ?? "")
			.replace(/^今年の?/, "")
			.replace(/^来年の?/, `${String(Number(month.slice(0, 4)) + 1)}年`),
	);
	return m?.[2] ? `${m[1] ?? month.slice(0, 4)}-${m[2].padStart(2, "0")}` : undefined;
}
function singleAmount(text: string) {
	if (/\d[千億兆]|[-−]\d|\d万\d|\d+〜\d/.test(text)) return;
	const found = text.match(/[\d,.]+(?:万円?|円)/g);
	return found?.length === 1 && found[0] ? money(found[0]) : undefined;
}
function goalsText(funds: Funds, text: string) {
	const matches = funds.goals.filter((g) => text.includes(g.name.normalize("NFKC")));
	return (matches.length ? matches : funds.goals)
		.slice(0, 5)
		.map((g) => {
			const s = g.status;
			const pace = !s
				? "今月の配分と残高を要確認"
				: !s.missing
					? "準備済み"
					: s.monthly === null
						? `期限到来、あと${yen(s.missing)}`
						: `あと${yen(s.missing)}、月${yen(s.monthly)}が目安`;
			return `${g.name}（${g.month}）　${pace}`;
		})
		.join("\n");
}
function extra(funds: Funds, text: string, amount: number, available: string) {
	const matches = funds.goals.filter((g) => text.includes(g.name.normalize("NFKC")));
	const g = matches.length === 1 ? matches[0] : undefined;
	if (!g?.status?.monthly || funds.monthly === null)
		return "積み立て中の目的を登録名で1つ指定してください。";
	const pace = BigInt(g.status.monthly) + BigInt(amount);
	const months = Number((BigInt(g.status.missing) + pace - 1n) / pace);
	const left = BigInt(available) - BigInt(funds.monthly) - BigInt(amount);
	return `${g.name}の月の目安に${yen(amount)}上乗せすると、月${yen(pace)}で${shiftMonth(funds.month, months)}に目標に届く計算です。ほかの積立目安も続けると、先月の余力に対して月${yen(left < 0 ? -left : left)}${left < 0 ? "不足します" : "残ります"}。期限到来分は別途必要です。登録内容は変更していません。`;
}
export function simulate(
	data: Pick<Data, "household" | "funds">,
	view: "expense" | "extra" | "plan",
	text: string,
) {
	const { funds } = data;
	const last = data.household.find((h) => h.month === shiftMonth(funds.month, -1));
	const pending = funds.goals.filter((g) => !g.status);
	const goal = goalsText(funds, text);
	if (pending.length)
		return `${goal}\n全体の試算には「${pending[0]?.name}」など${pending.length}件の今月の残高・配分の確認が必要です。`;
	if (!goal && view !== "expense") return "Webの「将来」で積立の目的と期限を設定してください。";
	if (
		last?.draft?.needsReview ||
		last?.income == null ||
		last.consumption == null ||
		last.principal == null ||
		last.available == null
	)
		return [goal, householdAnswer(data)].filter(Boolean).join("\n");
	return scenario(funds, text, view, {
		income: last.income,
		living: last.consumption,
		fixed: last.principal,
		available: last.available,
	});
}
function alternatives(funds: Funds, available: string, explicit = false) {
	if (funds.monthly === null) return "";
	if (BigInt(funds.monthly) <= BigInt(available))
		return explicit && funds.goals.length && funds.goals.every((g) => g.status?.monthly != null)
			? `月${yen(funds.monthly)}で各期限に間に合います。`
			: "";
	const budget = Number(available);
	const plan = allocate(funds.month, funds.goals, budget);
	if (!plan) return "";
	const gap = BigInt(funds.monthly) - BigInt(available);
	const intro = `均等に積むと月${yen(gap)}不足します。`;
	if (plan.extra)
		return [
			intro,
			`期限順でも、${plan.last}か月の余力${yen(plan.last * budget)}に対し必要額は${yen(plan.total)}。${plan.shortage ? `総額で${yen(plan.shortage)}不足。` : ""}毎月${yen(plan.extra)}余力を増やせば各期限に間に合う試算です。`,
		].join("\n");
	if (plan.phases.length > 6 || plan.names.length > 5) return intro;
	return [
		intro,
		"期限順の配分案です（試算のみ）。",
		...plan.phases.map((p) => {
			const title = p.from === p.through ? p.from : `${p.from}〜${p.through}`;
			const amounts = p.amounts
				.map((a, i) => (a ? `${plan.names[i]} ${yen(a)}` : ""))
				.filter(Boolean);
			const balances = p.balances.map((b, i) => `${plan.names[i]} ${yen(b)}`);
			return `${title} 毎月${amounts.join("、")}。期末見込は${balances.join("、")}。`;
		}),
	].join("\n");
}
function scenario(
	funds: Funds,
	text: string,
	view: "expense" | "extra" | "plan",
	last: { income: number; living: number; fixed: number; available: string },
) {
	const amount = singleAmount(text);
	if (view !== "plan" && !amount) return "試算したい金額を1つ、円または万円で教えてください。";
	if (view === "extra" && amount) return extra(funds, text, amount, last.available);
	const due: Parameters<typeof project>[0]["goals"] = funds.goals.map(({ month, status }) => ({
		month,
		status,
	}));
	let heading = [goalsText(funds, text), view === "plan" ? alternatives(funds, last.available) : ""]
		.filter(Boolean)
		.join("\n");
	if (view === "expense" && amount) {
		const month = expenseMonth(text, funds.month);
		if (!month || month < funds.month || monthIndex(month) - monthIndex(funds.month) > 1200)
			return "支出予定の年月を1つ指定してください。例「来月、旅行に3万円使える？」";
		due.push({ month, status: { missing: amount } });
		heading = `${month}に${yen(amount)}を一度使う場合（登録済みの目標とは別枠）`;
	}
	try {
		const report = project(
			{ month: funds.month, goals: due },
			{
				income: last.income,
				living: last.living,
				fixed: last.fixed,
				growth: 0,
				inflation: 0,
			},
		);
		const result = report.first
			? `${report.first}に初めて${yen(report.shortage)}不足する見込みです。`
			: "最後の期限まで不足しない見込みです。";
		return `${heading}\n来月から先月と同じ月${yen(last.available)}の余力で全目標を合わせると、${result}未配分の預金・運用益・物価変動は含みません。`;
	} catch {
		return "金額または期間が試算できる範囲を超えています。";
	}
}
function suggestion(review: Data["review"]) {
	return review ? [review.title, review.reason, review.action].join("\n") : "";
}

export function comparedText(row: CardReview["comparison"]) {
	if (!row) return "";
	const { now, prior, day, partial } = row;
	if (partial) {
		if (!prior) return "月途中のため月全体の増減は未確定です。";
		return `${periodText({ day, now, prior })}月全体の増減は未確定です。`;
	}
	const refunds = now.refund
		? `購入${yen(now.gross)} − 返金${yen(now.refund)} = 差引${yen(now.net)}`
		: "";
	if (!row.earlier || !prior) return refunds;
	return [
		refunds,
		`現在の明細で再計算すると、${periodText(row.earlier)}月全体では${change(now.net - prior.net)}です。`,
	]
		.filter(Boolean)
		.join("\n");
}
function change(delta: number) {
	return delta ? `${yen(Math.abs(delta))}${delta > 0 ? "増" : "減"}` : "同額";
}
function periodText({
	day,
	now,
	prior,
}: NonNullable<NonNullable<CardReview["comparison"]>["earlier"]>) {
	const average =
		prior.count && now.count && !prior.refund && !now.refund
			? `1回平均は${yen(Math.round(prior.net / prior.count))}から${yen(Math.round(now.net / now.count))}です。`
			: "";
	return `両月の1〜${day}日の取込分は前月${yen(prior.net)}（${prior.count}件）、当月${yen(now.net)}（${now.count}件）。${change(now.net - prior.net)}です。${average}`;
}
function byCard(cards: CardReview["cards"]) {
	if (cards.length < 2) return [];
	return cards.map((c) => {
		const parts = c.purposes.map((p) => `${p.name}${yen(p.yen)}`).join("、");
		return `${c.source}（${c.complete ? "確認済み" : "取込分のみ"}）${yen(c.total)} ${parts}`;
	});
}
function cardSummary(
	{ current, shops, total, previous, purposes, comparison, differences, cards }: CardReview,
	detail: boolean,
) {
	if (!current.source) return "";
	const basis = shops.some((s) => s.familyPurpose) ? "家族設定・推定" : "推定";
	const uses = shops.reduce((count, item) => count + item.count, 0);
	const top = shops.filter((item) => item.yen > 0).slice(0, 3);
	return [
		`${Number(current.month.slice(5))}月の${current.source}（${current.complete ? "確認済み" : "取込分のみ"}）`,
		"利用日ベースです。口座引落しと月がずれることがあり、家計収支には加算しません。",
		statementCoverage(uses),
		`利用${uses}回、合計${yen(total)}${shops.some((r) => r.refund) ? "（返金を反映）" : ""}`,
		...byCard(cards.filter((c) => c.active)),
		comparedText(comparison),
		...differences
			.slice(0, 3)
			.map(
				(r) =>
					`・${r.shop} ${yen(Math.abs(r.delta))}${r.delta > 0 ? "増" : "減"}（${r.previous}回→${r.current}回、平均${yen(r.oldUnit)}→${yen(r.unit)}）`,
			),
		differences.length
			? "平均は1回あたりの利用額です。購入品や個数が分からないため、商品価格が変化したとは断定できません。"
			: "",
		previous === null ? "" : `前月差 ${total > previous ? "+" : ""}${yen(total - previous)}`,
		...purposes
			.slice(0, 3)
			.map(
				(p) =>
					`${p.name}（${basis}） ${yen(p.yen)}${p.average === null ? "" : `（直前3か月平均 ${yen(p.average)}）`}`,
			),
		purposes.some((p) => p.name === "用途不明")
			? "「用途不明」は、明細はあるものの、利用先名から使い道を推定できなかった分です。合計に含んでいます。"
			: "",
		top.length ? "利用額の多い順" : "",
		...top.map(
			(r) =>
				`・${r.shop}　${yen(r.yen)}（${r.count}回）${detail && !r.refund && r.count > 1 ? ` 1回平均${yen(Math.round(r.yen / r.count))}` : ""}`,
		),
	]
		.filter(Boolean)
		.join("\n");
}
export function bankSummary(last: Data["household"][number] | undefined) {
	const groups = last?.direct?.slice(0, 3).map((p) => `${p.name} ${yen(p.yen)}`);
	const d = last?.draft;
	return [
		d
			? `銀行の直接払い ${yen(d.living)}、利息 ${yen(d.interest)}、カード引落 ${yen(d.cardPayments)}`
			: "",
		groups?.length ? `直接払いの主な用途（同期時点）　${groups.join("、")}` : "",
	]
		.filter(Boolean)
		.join("\n");
}
async function totalForPeriod(panel: AssetPanel, latest: string, ctx: ReviewContext) {
	// Decisions selected a recent range. Parse only the explicit duration here.
	const tokens = [...latest.normalize("NFKC").matchAll(/([0-9]+)\s*(?:か|カ|ケ|ヶ|箇)月/g)];
	const count = Number(tokens[0]?.[1]);
	if (tokens.length !== 1 || count < 2 || count > 12)
		return "合計する期間を2〜12か月で一つ教えてください。";
	const end = formatJst(ctx.at).slice(0, 7);
	const months = Array.from({ length: count }, (_, i) => shiftMonth(end, i - count + 1));
	const cards = await checkedRead(
		() => panel.spendingPeriod(months),
		(data) => data.length === months.length && data.every((c, i) => c.current.month === months[i]),
		ctx.check,
	);
	const label = `${months[0]}〜${end}の登録カード`;
	const incomplete = cards.filter((c) => !c.current.complete || !c.current.source);
	if (incomplete.length)
		return `${label}のうち${incomplete.map((c) => c.current.month).join("、")}は未登録または月途中です。全期間の合計は未確定です。`;
	const totals = new Map<string, bigint>();
	let total = 0n;
	for (const card of cards) {
		total += BigInt(card.total);
		for (const p of card.purposes) totals.set(p.name, (totals.get(p.name) ?? 0n) + BigInt(p.yen));
	}
	return [
		`${label}合計${yen(total)}`,
		...[...totals].map(([name, amount]) => `${name} ${yen(amount)}`),
	].join("\n");
}
async function capacity(panel: AssetPanel, latest: string) {
	const amount = singleAmount(latest.normalize("NFKC"));
	if (amount === undefined) return "試算に使う毎月の積立余力を一つ教えてください。";
	const { funds } = await panel.planning();
	const result = alternatives(funds, String(amount), true);
	return result
		? `余力を月${yen(amount)}と仮定した試算です。設定は変更していません。\n${result}`
		: "積立の残高・期限と配分を確認してから試算します。";
}
// Fund records hold the latest confirmed allocation, not a monthly ledger.
async function allocation(panel: AssetPanel, latest: string, context?: ReviewContext) {
	const target = reviewMonth(latest, context && { at: context.at });
	if (target === null) return "確認したい年月を一つ教えてください。";
	const rows = await panel.allocations();
	const named = rows.filter((r) => latest.normalize("NFKC").includes(r.name.normalize("NFKC")));
	const relevant = named.length ? named : rows;
	const selected = relevant.filter((r) => !target || r.confirmed === target);
	if (!selected.length)
		return `${target ?? "現在"}の確保額を確認できません。目的ごとに最後に確認した配分だけを保存しています。`;
	return [
		...selected.slice(0, 10).map((r) => `${r.confirmed} 確認分　${r.name}に${yen(r.held)}を確保`),
		"預金のうち目的別に割り当てた金額です。配分の変更だけでは預金や純資産の増減は分かりません。",
	].join("\n");
}
export async function consult(
	panel: AssetPanel,
	view: (typeof questions)[number],
	latest: string,
	observe?: (
		result: import("../../core/diagnostics").AssetResult,
		target?: import("./review-month").MonthlyTarget,
	) => void,
	context?: ReviewContext,
) {
	if (view === "allocation") return allocation(panel, latest, context);
	if (view === "capacity") return capacity(panel, latest);
	if (view !== "household" && view !== "spending")
		return simulate(await panel.planning(), view, latest.normalize("NFKC"));
	if (view === "spending" && context?.periodTotal) return totalForPeriod(panel, latest, context);
	const pair =
		view === "spending" && context?.compare ? adjacentMonths(latest, context.at) : undefined;
	const target = pair ?? targetMonth(latest, context);
	if (target === null) return "確認したい年月を一つ教えてください。";
	const data = await checkedRead(
		() =>
			panel.monthlyReview(
				target,
				context?.resolvedMonth === target ? context?.observedAt : undefined,
			),
		(row) => target === undefined || row.cards.current.month === target,
		context?.check,
	).catch(() => undefined);
	if (!data) {
		context?.check?.("incomplete");
		observe?.("failed");
		return "家計データの取得に失敗し、明細の有無は未確認です。再送は不要です。復旧後に同じ月を再照会して、利用先ごとの回数と金額から見直せます。";
	}
	const reply = monthlyAnswer(data, view, observe, context);
	if (!pair || data.cards.comparison?.prior) return reply;
	const comparison =
		data.cards.previous === null
			? "同じ条件の2か月分がそろわず、月全体の差は未確定です。"
			: `${shiftMonth(pair, -1)}は${yen(data.cards.previous)}、${pair}は${yen(data.cards.total)}。`;
	return [reply, comparison].join("\n");
}
function monthlyBank(last: Data["household"][number] | undefined) {
	return (
		bankSummary(last) || (last?.consumption != null ? `消費支出 ${yen(last.consumption)}` : "")
	);
}
function withBankContext(summary: string, bank: string, revisiting: boolean) {
	return summary && bank && revisiting
		? `${summary}\n利用日と引落日は異なることがあり、口座との差額だけでは原因を断定できません。`
		: summary;
}
function monthlyAnswer(
	data: Awaited<ReturnType<AssetPanel["monthlyReview"]>>,
	view: "household" | "spending",
	observe?: (
		result: import("../../core/diagnostics").AssetResult,
		target?: import("./review-month").MonthlyTarget,
	) => void,
	context?: ReviewContext,
) {
	const detail = context?.detail ?? false;
	const { cards } = data;
	const month = cards.current.month;
	const current = month === shiftMonth(data.funds.month, -1);
	const label = current ? `先月（${month}）` : month;
	const last = data.household.find((r) => r.month === month);
	const bank = monthlyBank(last);
	const card = withBankContext(cardSummary(cards, detail), bank, context?.resolvedMonth === month);
	const report = (found: boolean) =>
		observe?.(limitedBreakdown(cards) ? "limited" : availability(found), { month, view });
	if (context?.factsOnly && view === "spending") {
		report(!!card);
		return [label, card || "この月のカード明細は未登録です。"].join("\n\n");
	}
	const hasData = Boolean(card || bank || (last?.result && view === "household"));
	report(hasData);
	if (view === "household") {
		const status =
			card && !last?.result && !last?.draft
				? "家計全体の収支は未確定です。銀行の同期後に引落月で集計します。"
				: householdAnswer(data, month);
		return [
			label,
			status,
			bank,
			card,
			suggestion(current ? data.review : spendingReview(month, cards)),
		]
			.filter(Boolean)
			.join("\n\n");
	}

	const note = cardNote(cards, card, detail);
	return [label, last?.draft?.needsReview ? householdAnswer(data, month) : "", bank, card, note]
		.filter(Boolean)
		.join("\n\n");
}

// Track the coverage of confirmed statements without recording amounts or merchant names.
function limitedBreakdown({ current, shops, total, purposes }: CardReview) {
	if (!current.complete || total <= 0 || shops.some((s) => s.refund)) return false;
	const unknown = purposes.find((p) => p.name === "用途不明")?.yen ?? 0;
	return unknown >= total / 2 && shops.reduce((n, s) => n + s.count, 0) >= 10;
}

function availability(found: boolean) {
	return found ? "available" : "empty";
}

function statementCoverage(count: number) {
	return `登録済み${count}件の利用日・利用先・金額を集計できます。CSV原本・購入品名は保存していません。利用先から業種を推定できても、購入した商品は特定できません。`;
}
export function spendingInsight(cards: CardReview, detail: boolean) {
	if (!cards.shops.length) return "";
	const { repeated, single, refunded, hasRefund, focus, unclassified } = frequencyBreakdown(cards);
	const split = [
		[
			repeated ? `同じ利用先で月に複数回 ${yen(repeated)}` : "",
			single ? `1回のみ ${yen(single)}` : "",
		]
			.filter(Boolean)
			.join("、"),
		hasRefund ? `返金のある利用先は別集計で差引${yen(refunded)}です。` : "",
	].filter(Boolean);
	if (!detail) return split.join("\n");
	const advice =
		focus &&
		(focus.count > 1
			? `「${focus.shop}」の${focus.count}回は1回平均${yen(Math.round(focus.yen / focus.count))}です。頻度と単価を分けて見ると、見直す余地が分かります。`
			: `「${focus.shop}」はこの月に1回で${yen(focus.yen)}です。この1件を除くと利用額は${yen(cards.total - focus.yen)}です。`);
	return [...split, advice, unknownBreakdown(cards, unclassified)].filter(Boolean).join("\n");
}
function unknownBreakdown(cards: CardReview, shops: CardReview["shops"]) {
	if (!cards.current.complete || !shops.length || cards.shops.some((s) => s.refund)) return "";
	const unknown = cards.purposes.find((p) => p.name === "用途不明")?.yen ?? 0;
	if (unknown <= 0 || cards.total <= 0) return "";
	const covered = shops.reduce((sum, s) => sum + s.yen, 0);
	return [
		`用途不明は利用額の${Math.round((100 * unknown) / cards.total)}%です。明細の利用先名が分類ルールに一致せず、買った品目までは分かりません。`,
		...shops.map((s) => `・${s.shop}　${yen(s.yen)}（${s.count}回）`),
		`${shops.length === 1 ? shops[0]?.shop : `上位${shops.length}店`}で計${yen(covered)}。ここを分類できれば用途不明は残り${yen(unknown - covered)}です。`,
		limitedBreakdown(cards)
			? "まずこの利用先について、公開情報で業種を確認し、用途を絞れる分から分類を見直すのがおすすめです。"
			: "",
	]
		.filter(Boolean)
		.join("\n");
}
function cardNote(cards: CardReview, card: string, detail: boolean) {
	const review = spendingReview(cards.current.month, cards);
	if (!card) {
		const months = cards.nearbyMonths;
		return months?.length
			? `この月のカード明細は未登録です。${months.join("、")}の明細はあります。請求月と利用月がずれることがあるので、${months[0]}の支出を利用先別の金額と回数で見るのがおすすめです。`
			: "この月のカード明細は未登録です。請求月と利用月がずれることがあるので、まず利用日を基準に前後の月を確認できます。同じカードの確認済み明細が4か月分そろうと、支出の増加も比較できます。";
	}
	if (review && !detail) return suggestion(review);
	return [
		spendingInsight(cards, detail),
		review
			? suggestion(review)
			: cards.periods === 3
				? "この月のカード利用で見直し候補になる増加はありませんでした。"
				: "",
	]
		.filter(Boolean)
		.join("\n");
}
