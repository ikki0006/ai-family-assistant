import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { type AssetApi, type Portfolio, amount } from "../application/assets";
import type { BriefingApi } from "../application/briefings";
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

function MonthlyLink({ api }: { api: BriefingApi }) {
	const query = useQuery({
		queryKey: ["briefings"],
		queryFn: api.read,
		retry: false,
		refetchOnWindowFocus: false,
	});
	const settings = query.data?.settings;
	const [busy, wait] = useState(false);
	const [notice, say] = useState("");
	async function toggle() {
		if (!settings) return;
		wait(true);
		try {
			const outcome = await api.save({ ...settings, assetReminder: !settings.assetReminder });
			await query.refetch({ throwOnError: true });
			say(
				outcome === "ok"
					? "月初の案内を変更しました。"
					: "先に変更がありました。設定を確認してください。",
			);
		} catch {
			say("変更を確認できません。再読み込みしてください。");
		} finally {
			wait(false);
		}
	}
	return (
		<div className="space-y-2 rounded-xl bg-muted p-3 mt-3">
			<p className="font-semibold">毎月1日の朝に資産画面へのリンクを案内</p>
			<p>金額の配信は下で別に設定します。朝の予定がオフの間は届きません。</p>
			{settings && !query.error ? (
				<Button disabled={busy || query.isFetching} variant="outline" onClick={() => void toggle()}>
					{settings.assetReminder ? "月初の案内を停止" : "月初の案内を開始"}
				</Button>
			) : (
				<p>{query.error ? "月初の設定を取得できませんでした。" : "確認中…"}</p>
			)}
			{notice && <output>{notice}</output>}
		</div>
	);
}
export function FamilyGoal({
	briefings,
	data,
	api,
	refresh,
}: { data: Portfolio; api: AssetApi; briefings: BriefingApi; refresh: () => void }) {
	const [open, show] = useState(false);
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
					LINE金額配信 {report ? "オン" : "オフ"}
				</span>
			</div>
			<Progress data={data} />
			<GoalOutlook data={data} />
			<details onToggle={(e) => show(e.currentTarget.open)} className="border-t pt-3 text-sm">
				<summary className="cursor-pointer font-semibold text-primary">
					目標とLINE配信を設定
				</summary>
				{open && <MonthlyLink api={briefings} />}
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
						朝の通知に毎月1日は先月の結果、15日は今月の状況・目標の進捗、先月の収支・用途別集計と見直し候補1件（店名・目的名なし）を追加します。月初の案内もオンにすると、25日に未確認の口座数をお知らせします。予定や会話から予算の相談を提案するときも、すぐ使える額を添えます。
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
