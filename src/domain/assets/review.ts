import type { fundView } from "./funds";
import type { householdView } from "./household";
import { shiftMonth, type spendingView } from "./spending";

type Plans = ReturnType<typeof fundView>;
type Household = ReturnType<typeof householdView>;

function delayed(funds: Plans) {
	const candidates = funds.goals.filter((g) => g.status && g.status.held < g.status.planned);
	const goal = candidates.sort(
		(a, b) => a.month.localeCompare(b.month) || a.id.localeCompare(b.id),
	)[0];
	if (!goal?.status) return null;
	const { planned, held, monthly } = goal.status;
	const gap = (planned - held).toLocaleString("ja-JP");
	return {
		topic: "fund" as const,
		title: goal.name,
		reason:
			monthly === null
				? `積み立て期限を迎え、あと${gap}円です。`
				: `今月の計画に対して${gap}円遅れています。来月からの目安は月${monthly.toLocaleString("ja-JP")}円です。`,
		action:
			monthly === null
				? "残りの必要額と期限を見直しませんか？"
				: "毎月の積立額か期限を見直しませんか？",
	};
}
function capacity(rows: Household, month: string) {
	const recent = rows.filter((r) => r.month === month || r.month === shiftMonth(month, -1));
	if (
		recent.length !== 2 ||
		!recent.every((r) => r.difference !== null && BigInt(r.difference) < 0n)
	)
		return null;
	return {
		topic: "capacity" as const,
		title: "積み立ての負担",
		reason: "直近2か月の元本返済後の積立余力は、どちらも今後の月の積立目安を下回っています。",
		action: "臨時の支出があったかを確認し、今の積立額を続けられるか話し合いませんか？",
	};
}
export function planReview(funds: Plans, household: Household) {
	const month = shiftMonth(funds.month, -1);
	const plan = delayed(funds);
	if (plan) return plan;
	const pressure =
		funds.monthly !== null && BigInt(funds.monthly) > 0n && capacity(household, month);
	return pressure || null;
}
export function spendingReview(month: string, spending: ReturnType<typeof spendingView>) {
	const item = spending.suggestion;
	if (spending.current.month !== month || !item || item.frequency === null || item.average === null)
		return null;
	const saving = item.yen - item.average;
	return {
		topic: "spending" as const,
		title: `${item.shop}の利用`,
		reason: `${item.sustained ? "2か月続けて支出が増えています。" : ""}${spending.current.source}で、直前3か月平均の月${item.frequency.toFixed(1)}回・${item.average.toLocaleString("ja-JP")}円から、対象月は${item.count}回・${item.yen.toLocaleString("ja-JP")}円に増えました。`,
		action: `これまでの平均より${saving.toLocaleString("ja-JP")}円多く使いました。予定していた支出でしたか？`,
	};
}
