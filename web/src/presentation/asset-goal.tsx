import { useState } from "react";
import { type AssetApi, type Portfolio, amount } from "../application/assets";
import { GoalOutlook } from "./asset-projection";
import { Button } from "./ui/button";

const field = "mt-1 min-h-11 w-full min-w-0 rounded-xl border bg-background px-3 text-base";
function Progress({ data }: { data: Portfolio }) {
	const {
		settings: { goal },
		progress,
		summary,
	} = data;
	if (!goal)
		return (
			<p className="text-sm text-muted-foreground">
				目標額と期限を決めて、毎月の進み具合を確認できます。
			</p>
		);
	return (
		<>
			<div className="flex flex-wrap items-baseline justify-between gap-1">
				<p className="text-lg font-semibold tabular-nums">{goal.yen.toLocaleString("ja-JP")}円</p>
				<p className="text-sm">
					{goal.month} まで{goal.month < (summary.trend[0]?.month ?? "") && "（期限経過）"}
				</p>
			</div>
			{progress ? (
				<>
					<p className="text-sm">今月の達成率（速報）</p>
					<progress
						aria-label="純資産の目標達成率"
						className="goal-progress mt-1 h-2 w-full overflow-hidden rounded-full bg-secondary"
						value={Math.max(0, Math.min(100, Number(progress.percent)))}
						max={100}
					/>
					<div className="flex flex-wrap justify-between gap-1 text-sm tabular-nums">
						<span>{progress.percent}%</span>
						<span>
							{progress.remaining === "0"
								? "目標額以上"
								: `あと ${BigInt(progress.remaining).toLocaleString("ja-JP")}円`}
						</span>
					</div>
				</>
			) : (
				<p className="text-sm">今月の全口座を確認すると達成率を表示します。</p>
			)}
		</>
	);
}

export function FamilyGoal({
	data,
	api,
	refresh,
}: { data: Portfolio; api: AssetApi; refresh: () => void }) {
	const { goal, version, report } = data.settings;
	const [raw, setRaw] = useState(String(goal?.yen ?? ""));
	const [month, setMonth] = useState(goal?.month ?? "");
	const [enabled, setEnabled] = useState(report);
	const [weekly, setWeekly] = useState(data.settings.weekly);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	async function save() {
		setBusy(true);
		try {
			const target = raw.trim() || month ? { yen: amount(raw), month } : null;
			if (target && (!target.yen || !/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(month)))
				throw Error("1円以上の目標額と目標月を入力してください。");
			await api.change({
				type: "settings",
				version,
				goal: target,
				report: enabled,
				weekly: enabled && weekly,
			});
			refresh();
		} catch (e) {
			setError(e instanceof Error ? e.message : "保存できませんでした。");
			setBusy(false);
		}
	}
	return (
		<section className="space-y-2 rounded-2xl border bg-card p-4">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h2 className="font-bold">純資産の目標</h2>
				<span className="text-xs text-muted-foreground">
					LINE自動配信 {report ? "オン" : "オフ"}
				</span>
			</div>
			<Progress data={data} />
			<GoalOutlook data={data} />
			<details className="border-t pt-3 text-sm">
				<summary className="cursor-pointer font-semibold text-primary">
					目標とLINE配信を設定
				</summary>
				<form
					className="mt-4 space-y-4"
					onSubmit={(e) => {
						e.preventDefault();
						void save();
					}}
				>
					<div className="grid gap-3 sm:grid-cols-2">
						<label>
							目標額（円）
							<input
								className={field}
								inputMode="numeric"
								value={raw}
								onChange={(e) => setRaw(e.target.value)}
							/>
						</label>
						<label>
							目標月
							<input
								className={field}
								type="month"
								placeholder="2030-12"
								value={month}
								onChange={(e) => setMonth(e.target.value)}
							/>
						</label>
					</div>
					<p className="text-muted-foreground">
						目標は任意です。両方を空にして保存すると解除できます。
					</p>
					<label className="flex items-start gap-2 font-semibold">
						<input
							className="mt-0.5 size-5 shrink-0 accent-primary"
							type="checkbox"
							checked={enabled}
							onChange={(e) => {
								setEnabled(e.target.checked);
								if (!e.target.checked) setWeekly(false);
							}}
						/>
						家族LINEに金額・未確認の口座名を自動配信する
					</label>
					<p>
						朝の通知に毎月1日は先月の結果、15日は今月の状況と目標の進捗を追加します。声かけ設定で資産更新の案内もオンにすると、25日に未確認の口座数をお知らせします。予定や会話から予算の相談を提案するときも、すぐ使える額を添えます。
					</p>
					<label className="flex items-start gap-2 font-semibold">
						<input
							className="mt-0.5 size-5 shrink-0 accent-primary"
							type="checkbox"
							disabled={!enabled}
							checked={weekly}
							onChange={(e) => setWeekly(e.target.checked)}
						/>
						月曜の朝に資産の見直しを提案する
					</label>
					<p>
						自動配信と朝の通知がオンのとき、今月が期限の純資産目標が未達の場合に、金額・口座名を含まない提案を朝のまとめに1件まで添えます。
					</p>
					<p className="text-muted-foreground">
						自動配信がオフでも、家族LINEでくろひつじに資産を質問すると金額を回答します。
					</p>
					{error && <p role="alert">{error}</p>}
					<Button type="submit" disabled={busy}>
						設定を保存
					</Button>
				</form>
			</details>
		</section>
	);
}
