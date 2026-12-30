import { monthIndex, project } from "../../../shared/life-plan";
import { spendingReview } from "../../domain/assets/review";
import { shiftMonth } from "../../domain/assets/spending";
import type { AssetPanel } from "../ports/assets";
import { money } from "./line-input";

export const questions = ["household", "spending", "plan", "expense", "extra"] as const;
type Data = Awaited<ReturnType<AssetPanel["web"]>>;
type Funds = Data["funds"];
const yen = (value: number | string | bigint) => `${BigInt(value).toLocaleString("ja-JP")}円`;
export function householdAnswer({ household, funds }: Data) {
	const last = household.find((r) => r.month === shiftMonth(funds.month, -1));
	if (!last?.result) return "先月の手取りと消費支出を教えてください。";
	const { savings, rate } = last.result;
	const room =
		last.available === null
			? "元本返済額も教えてください。返済がなければ「先月の元本返済は0円」と送れます。"
			: `元本返済後の積立余力は月${yen(last.available)}です。`;
	return [
		`先月の家計収支は${yen(savings)}です。`,
		rate === null ? "" : `貯蓄率は${rate}%です。`,
		room,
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
	if (/[千億兆]|[-−]\d|\d万\d/.test(text)) return;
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
export function simulate(data: Data, view: "expense" | "extra" | "plan", text: string) {
	const { funds } = data;
	const last = data.household.find((h) => h.month === shiftMonth(funds.month, -1));
	const pending = funds.goals.filter((g) => !g.status);
	const goal = goalsText(funds, text);
	if (pending.length)
		return `${goal}\n全体の試算には「${pending[0]?.name}」など${pending.length}件の今月の残高・配分の確認が必要です。`;
	if (!goal && view !== "expense") return "Webの「将来」で積立の目的と期限を設定してください。";
	if (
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
	let heading = goalsText(funds, text);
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
export async function consult(panel: AssetPanel, view: (typeof questions)[number], latest: string) {
	const data = await panel.web();
	if (view === "household") return householdAnswer(data);
	if (view !== "spending") return simulate(data, view, latest.normalize("NFKC"));
	const month = shiftMonth(data.funds.month, -1);
	const details = await panel.spending(month);
	const review = spendingReview(month, details);
	if (review) return [review.title, review.reason, review.action].join("\n");
	return details.periods < 3
		? "比較には先月まで同じカードで4か月分の明細確認が必要です。"
		: "先月のカード利用で見直し候補になる増加はありませんでした。";
}
