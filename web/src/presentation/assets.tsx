import { useEffect, useState } from "react";
import type { AssetApi, Portfolio } from "../application/assets";
import { Updates } from "./asset-editor";
import { Funds } from "./asset-funds";
import { FamilyGoal } from "./asset-goal";
import { Household } from "./asset-household";
import { LifePlan } from "./asset-life-plan";
import { Spending } from "./asset-spending";
import { Dashboard } from "./asset-summary";
import { BrowserTest } from "./browser-test";
import { Header } from "./portal";
import { Button } from "./ui/button";
const date = new Intl.DateTimeFormat("ja-JP", {
	timeZone: "Asia/Tokyo",
	dateStyle: "medium",
	timeStyle: "short",
});
function Review({ review }: { review: Portfolio["review"] }) {
	if (!review) return null;
	return (
		<section className="mb-4 space-y-2 break-all rounded-2xl border bg-secondary p-4">
			<h2 className="font-bold">くろひつじから今月の提案</h2>
			<h3 className="font-semibold">{review.title}</h3>
			<p className="text-sm">{review.reason}</p>
			<p className="text-sm font-semibold">{review.action}</p>
		</section>
	);
}
function History({ account }: { account: Portfolio["accounts"][number] }) {
	const latest = account.history[0];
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
				<details className="mt-2 text-sm">
					<summary className="cursor-pointer text-primary">履歴（直近100件まで）</summary>
					{account.history.map((row) => (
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
export function Assets({ api }: { api: AssetApi }) {
	const [data, set] = useState<Portfolio | null>();
	const [loading, load] = useState(true);
	const [edit, editing] = useState(false);
	const [revision, reload] = useState(0);
	useEffect(() => {
		document.title = "資産 | くろひつじ";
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
			<Header section="assets" />
			<main className="mx-auto max-w-4xl space-y-4 px-4 py-7 sm:px-8">
				<div className="flex items-center justify-between">
					<h1 className="text-2xl font-bold">資産</h1>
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
							<div className="mb-4 flex gap-2">
								<Button
									aria-pressed={!edit}
									variant={edit ? "outline" : "default"}
									onClick={() => editing(false)}
								>
									家族の資産
								</Button>
								<Button
									aria-pressed={edit}
									variant={edit ? "default" : "outline"}
									onClick={() => editing(true)}
								>
									登録・まとめて更新
								</Button>
							</div>
							<div hidden={edit}>
								<Review review={data.review} />
								<Dashboard
									funds={
										<Funds
											key={
												data.viewer +
												data.funds?.version +
												JSON.stringify(data.accounts.map((a) => [a.id, a.head, a.version]))
											}
											data={data}
											api={api}
											refresh={() => reload((n) => n + 1)}
										/>
									}
									data={data}
									history={(account) => <History account={account} />}
								>
									{data.funds && <LifePlan key={data.viewer} funds={data.funds} />}
									{data.funds && (
										<Spending
											refresh={() => reload((n) => n + 1)}
											key={data.viewer}
											api={api}
											today={data.funds.month}
										/>
									)}
									{data.household && (
										<Household
											key={data.viewer}
											data={data}
											api={api}
											refresh={() => reload((n) => n + 1)}
										/>
									)}
									<FamilyGoal
										key={data.viewer + data.settings.version}
										data={data}
										api={api}
										refresh={() => reload((n) => n + 1)}
									/>
								</Dashboard>
							</div>
							<div hidden={!edit}>
								<p className="mb-3 text-sm">
									家族で登録した口座は、誰でも残高や内訳を更新できます。
								</p>
								<BrowserTest api={api} key={data.viewer} />
								{!data.accounts.length && <p>口座はまだありません。</p>}
								<Updates
									key={data.viewer}
									data={data}
									api={api}
									refresh={() => reload((n) => n + 1)}
									history={(account) => <History account={account} />}
								/>
							</div>
						</>
					)}
				</div>
			</main>
		</>
	);
}
