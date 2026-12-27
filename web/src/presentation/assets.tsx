import { useEffect, useState } from "react";
import type { AssetApi, Portfolio } from "../application/assets";
import { Updates } from "./asset-editor";
import { Header } from "./portal";
import { Button } from "./ui/button";
const date = new Intl.DateTimeFormat("ja-JP", {
	timeZone: "Asia/Tokyo",
	dateStyle: "medium",
	timeStyle: "short",
});
function History({ account }: { account: Portfolio["accounts"][number] }) {
	const latest = account.history[0];
	return (
		<article>
			<h2 className="break-all font-bold">{account.name}</h2>
			<p className="mt-2 text-2xl font-bold tabular-nums">
				{latest ? `${latest.yen.toLocaleString("ja-JP")}円` : "未記録"}
			</p>
			{latest && (
				<details className="mt-2 text-sm">
					<summary className="cursor-pointer text-primary">履歴（直近100件まで）</summary>
					{account.history.map((row) => (
						<p key={row.seq} className="mt-2 flex flex-wrap justify-between gap-2">
							<time>{date.format(new Date(row.at))}</time>
							<span>{row.yen.toLocaleString("ja-JP")}円</span>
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
							<p>自分の口座・本人申告額（日本時間）</p>
							{!data.accounts.length && <p>口座はまだありません。</p>}
							<Updates
								key={data.accounts.map((a) => a.id).join()}
								data={data}
								api={api}
								refresh={() => reload((n) => n + 1)}
								history={(account) => <History account={account} />}
							/>
						</>
					)}
				</div>
			</main>
		</>
	);
}
