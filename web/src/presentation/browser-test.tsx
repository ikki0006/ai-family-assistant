import { useEffect, useState } from "react";
import type { AssetApi } from "../application/assets";
import { Button } from "./ui/button";

type Result = Awaited<ReturnType<AssetApi["check"]>>;
const stages = {
	login: "ログイン画面まで確認",
	homepage: "トップページまで確認",
	unavailable: "接続を確認できませんでした",
};

export function BrowserTest({ api }: { api: AssetApi }) {
	const [pending, setPending] = useState<Result["type"]>();
	const [result, setResult] = useState<Result>();
	const [error, setError] = useState("");
	useEffect(() => {
		if (result?.type !== "demo") return;
		const clear = () => setResult(undefined);
		const timer = window.setTimeout(clear, 55000);
		window.addEventListener("pagehide", clear);
		return () => {
			window.clearTimeout(timer);
			window.removeEventListener("pagehide", clear);
		};
	}, [result]);
	async function run(mode: Result["type"]) {
		setResult(undefined);
		setPending(mode);
		setError("");
		try {
			setResult(await api.check(mode));
		} catch (e) {
			setError(e instanceof Error ? e.message : "接続テストに失敗しました。");
		} finally {
			setPending(undefined);
		}
	}
	return (
		<details className="mb-4 rounded-2xl border bg-card p-4 text-sm">
			<summary className="cursor-pointer font-semibold">銀行の接続テスト</summary>
			<p className="mt-3 text-muted-foreground">
				PayPay銀行とりそな銀行のログイン画面まで開けるか確認します。ログインや残高の取得・保存は行いません。
			</p>
			<div className="my-3 flex flex-wrap gap-2">
				<Button disabled={!!pending} onClick={() => run("banks")}>
					2行を確認
				</Button>
				<Button disabled={!!pending} variant="outline" onClick={() => run("demo")}>
					操作デモを準備
				</Button>
			</div>
			<div aria-live="polite">
				{pending && (pending === "banks" ? "接続を確認中です…" : "デモを準備中です…")}
				{error && <p role="alert">{error}</p>}
				{result?.type === "banks" && (
					<dl className="space-y-1">
						{(["paypay", "resona"] as const).map((bank) => (
							<div key={bank} className="flex flex-wrap justify-between gap-x-3">
								<dt>{bank === "paypay" ? "PayPay銀行" : "りそな銀行"}</dt>
								<dd>{stages[result[bank]]}</dd>
							</div>
						))}
					</dl>
				)}
				{result?.type === "demo" && (
					<>
						<p>架空の口座を使います。1分以内に開き、リンクは共有しないでください。</p>
						<a
							className="mt-2 inline-flex min-h-11 items-center font-bold text-primary underline"
							href={result.url}
							target="_blank"
							rel="noopener noreferrer"
							onClick={() => setResult(undefined)}
						>
							操作デモを開く（別タブ）
						</a>
					</>
				)}
			</div>
		</details>
	);
}
