import { useEffect, useState } from "react";
import type { AssetApi, Portfolio } from "../application/assets";
import type { BriefingApi } from "../application/briefings";
import { Updates } from "./asset-editor";
import { Funds } from "./asset-funds";
import { FamilyGoal } from "./asset-goal";
import { Household } from "./asset-household";
import { LifePlan } from "./asset-life-plan";
import { Spending } from "./asset-spending";
import { AccountAnalysis, Dashboard } from "./asset-summary";
import { type AssetView, Header, assetTitle } from "./portal";
import { Button } from "./ui/button";
const date = new Intl.DateTimeFormat("ja-JP", {
	timeZone: "Asia/Tokyo",
	dateStyle: "medium",
	timeStyle: "short",
});
function History({ account }: { account: Portfolio["accounts"][number] }) {
	const latest = account.history[0];
	const [open, show] = useState(false);
	return (
		<article>
			<h2 className="break-all font-bold">{account.name}</h2>
			<p className="mt-2 text-2xl font-bold tabular-nums">
				{latest ? `${latest.yen.toLocaleString("ja-JP")}円` : "未記録"}
			</p>
			{latest && (
				<p className="text-sm text-muted-foreground">{date.format(new Date(latest.at))} 時点</p>
			)}
			{latest?.details?.fx && (
				<p className="text-sm">
					米ドル {latest.details.fx.usd} × {latest.details.fx.rate}円
				</p>
			)}
			{latest?.details?.parts
				.map((p) => `${p.category}・${p.plan} ${p.yen.toLocaleString("ja-JP")}円`)
				.join(" / ")}
			{latest && (
				<details className="mt-2 text-sm" onToggle={(e) => show(e.currentTarget.open)}>
					<summary className="cursor-pointer text-primary">履歴（直近100件まで）</summary>
					{open &&
						account.history.map((row) => (
							<p key={row.seq} className="mt-2 flex flex-wrap justify-between gap-2">
								<time>{date.format(new Date(row.at))}</time>
								<span>{row.yen.toLocaleString("ja-JP")}円</span>
								{row.details?.fx && (
									<span className="basis-full text-xs">
										米ドル {row.details.fx.usd} × {row.details.fx.rate}円
									</span>
								)}
							</p>
						))}
				</details>
			)}
		</article>
	);
}
export function Assets({
	api,
	briefings,
	view,
}: { api: AssetApi; briefings: BriefingApi; view: AssetView }) {
	const [data, set] = useState<Portfolio | null>();
	const [loading, load] = useState(true);
	const title = assetTitle(view);
	useEffect(() => {
		document.title = `${title} | くろひつじ`;
		window.scrollTo(0, 0);
	}, [title]);
	const [revision, reload] = useState(0);
	const refreshData = () => reload((n) => n + 1);
	useEffect(() => {
		let id = revision;
		const refresh = () => {
			const current = ++id;
			load(true);
			if (!document.hidden)
				void api.load().then(
					(result) => {
						if (id === current) {
							set(result);
							load(false);
						}
					},
					() => {
						if (id === current) {
							set(null);
							load(false);
						}
					},
				);
		};
		document.addEventListener("visibilitychange", refresh);
		window.addEventListener("pageshow", refresh);
		refresh();
		return () => {
			id++;
			document.removeEventListener("visibilitychange", refresh);
			window.removeEventListener("pageshow", refresh);
		};
	}, [api, revision]);
	return (
		<>
			<Header section={view} />
			<main className="mx-auto max-w-4xl space-y-4 px-4 py-7 sm:px-8">
				<div className="flex items-center justify-between">
					<h1 className="text-2xl font-bold">{title}</h1>
					<Button variant="outline" onClick={() => reload((n) => n + 1)}>
						更新
					</Button>
				</div>
				{loading && <output>読み込み中…</output>}
				<div hidden={loading}>
					{data === null ? (
						<p role="alert">資産を取得できませんでした。ログイン状態を確認してください。</p>
					) : !data ? null : (
						<>
							{view === "assets" && <Dashboard data={data} />}
							<div key={data.viewer}>
								<div hidden={view !== "household"} className="space-y-4">
									{data.household && <Household data={data} api={api} refresh={refreshData} />}
									{data.funds && (
										<Spending api={api} today={data.funds.month} refresh={refreshData} />
									)}
								</div>
								<div hidden={view !== "future"} className="space-y-4">
									<Funds data={data} api={api} refresh={refreshData} />
									{data.funds && <LifePlan funds={data.funds} previous={data.household?.[0]} />}
									<FamilyGoal
										key={data.settings.version}
										briefings={briefings}
										data={data}
										api={api}
										refresh={refreshData}
									/>
								</div>
								<div hidden={view !== "accounts"} className="space-y-4">
									<p className="text-sm text-muted-foreground">
										家族で登録した口座は、誰でも残高や内訳を更新できます。
									</p>
									{!data.accounts.length && <p>口座はまだありません。</p>}
									<Updates
										data={data}
										api={api}
										refresh={refreshData}
										history={(account) => <History account={account} />}
									/>
									{view === "accounts" && <AccountAnalysis data={data} />}
								</div>
							</div>
						</>
					)}
				</div>
			</main>
		</>
	);
}
