import { forecast } from "../application/asset-forecast";
import type { Portfolio } from "../application/assets";
import { monthLabel, yen } from "./asset-charts";

function Projection({
	estimate,
}: { estimate: NonNullable<NonNullable<ReturnType<typeof forecast>>["estimate"]> }) {
	const { target, projected, current, reached, monthly, intervals } = estimate;
	const max = projected > target ? projected : target;
	const min = projected < current ? projected : current;
	const y = (n: bigint) => 88 - 76 * (Number(n - min) / Number(max - min));
	return (
		<div className="grid items-center gap-3 sm:grid-cols-2">
			<div>
				<svg
					viewBox="0 0 300 100"
					aria-hidden="true"
					className="mx-auto max-h-36 w-full text-primary"
				>
					<path
						d={`M8 ${y(target)} H292`}
						stroke="currentColor"
						strokeDasharray="4 4"
						opacity=".8"
					/>
					<path d={`M8 ${y(current)} L292 ${y(projected)}`} stroke="currentColor" strokeWidth="3" />
					<circle cx="8" cy={y(current)} r="4" fill="currentColor" />
					<circle cx="292" cy={y(projected)} r="5" fill="currentColor" />
				</svg>
				<p className="flex justify-between text-xs text-muted-foreground">
					<span>先月</span>
					<span>破線は目標額</span>
					<span>目標月</span>
				</p>
			</div>
			<div className="space-y-1 text-sm">
				<p>
					直近{intervals}か月の平均増減　{monthly > 0n ? "+" : ""}
					{yen(monthly)} / 月
				</p>
				<p>
					目標月の試算　<strong>{yen(projected)}</strong>
				</p>
				<p className="font-semibold text-primary">
					{reached
						? `${reached}に目標額に届くペースです。`
						: `目標額まで ${yen(target - projected)} 不足する見込みです。`}
				</p>
				<p className="text-xs text-muted-foreground">
					入出金や評価額の変化を含む過去の平均が続くと仮定した目安です。
				</p>
			</div>
		</div>
	);
}
export function GoalOutlook({ data }: { data: Portfolio }) {
	const goal = data.settings.goal;
	if (data.progress?.remaining === "0") return null;
	const result = forecast(data.summary.trend.slice(1), goal);
	if (!result || !goal) return null;
	return (
		<div className="space-y-2 rounded-xl bg-muted p-3">
			<p className="text-sm font-semibold">先月までの確認済み残高による試算</p>
			<p className="text-sm">
				{monthLabel(goal.month)}までに必要な増加額　<strong>月 {yen(result.required)}</strong>
			</p>
			{result.estimate ? (
				<Projection estimate={result.estimate} />
			) : (
				<p className="text-xs text-muted-foreground">
					先月まで3か月以上連続で全口座を確認すると、目標月の予測を表示します。
				</p>
			)}
		</div>
	);
}
