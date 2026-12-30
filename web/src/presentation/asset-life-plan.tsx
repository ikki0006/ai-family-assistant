import { useState } from "react";
import { type Assumptions, project } from "../../../shared/life-plan";
import { type Portfolio, amount } from "../application/assets";
import { timeline } from "../application/life-plan";
import { monthLabel, yen } from "./asset-charts";
import { Button } from "./ui/button";

type Funds = Portfolio["funds"];
const field = "block min-h-11 w-full rounded-xl border bg-background px-3 text-base";
function Outlook({ funds, input }: { funds: Funds; input: Assumptions }) {
	let report: ReturnType<typeof project>;
	try {
		report = project(funds, input);
	} catch (e) {
		return <p role="alert">{e instanceof Error ? e.message : "計算できません。"}</p>;
	}
	return (
		<div className="space-y-2">
			<p className="font-bold">
				{report.first
					? `この前提では${monthLabel(report.first)}に初めて不足します`
					: "この前提では最後の期限まで不足はありません"}
			</p>
			<p>
				金額は円。マイナスは累計不足額です。初年は今月から、最終年は最後の期限までを表示します。
			</p>
			<div className="overflow-auto max-h-80">
				<table className="w-full text-right tabular-nums text-xs">
					<thead className="sticky top-0 bg-card">
						<tr>
							<th>年</th>
							<th>目標の不足分</th>
							<th>期間内最低</th>
							<th>期末残額</th>
						</tr>
					</thead>
					<tbody>
						{report.years.map((r) => (
							<tr key={r.year} className={r.minimum < 0 ? "bg-warm text-warm-ink" : "border-t"}>
								<th className="py-3">{r.year}</th>
								{[r.need, r.minimum, r.end].map((n, i) => (
									<td key={["need", "min", "end"][i]} className="px-1">
										{n.toLocaleString("ja-JP")}
									</td>
								))}
							</tr>
						))}
					</tbody>
				</table>
			</div>
		</div>
	);
}
type Previous = Portfolio["household"][number] | undefined;
function Scenario({ funds, previous }: { funds: Funds; previous: Previous }) {
	const [values, change] = useState<{ income: string; living: string; fixed: string }>();
	const base = previous?.result ? previous : null;
	const current = values ?? {
		income: String(base?.income ?? ""),
		living: String(base?.consumption ?? ""),
		fixed: String(base?.principal ?? ""),
	};
	const [input, set] = useState<Assumptions>();
	const [error, warn] = useState("");
	function calculate(data: FormData) {
		try {
			change(current);
			set({
				income: amount(String(data.get("income"))),
				fixed: amount(String(data.get("fixed"))),
				living: amount(String(data.get("living"))),
				inflation: Number(data.get("inflation")),
				growth: Number(data.get("growth")),
			});
			warn("");
		} catch (e) {
			warn(e instanceof Error ? e.message : "入力内容を確認してください。");
		}
	}
	return (
		<div className="space-y-3 rounded-xl bg-muted p-3">
			<h3 className="font-bold">家計の余力を試算</h3>
			<p>
				来月からの手取りを一定とし、生活費とローン返済などを引いた残りを毎月積み立てます。下の生活費に目標の支出や積立額は含めません。
			</p>
			<p>
				各期限に目標額のうち未確保分を一度だけ引きます。期限到来分は今月扱いです。未配分の預金や年金は使いません。
			</p>
			<form
				className="space-y-3"
				onChange={() => set(undefined)}
				onSubmit={(e) => {
					e.preventDefault();
					calculate(new FormData(e.currentTarget));
				}}
			>
				{base && (
					<p className="rounded-lg bg-secondary p-3">
						{monthLabel(base.month)}の家計を{values ? "再利用できます" : "初期値にしています"}
						。利息は生活費に含め、臨時支出は除いてください。
						{values && (
							<Button
								variant="outline"
								onClick={() => {
									change(undefined);
									set(undefined);
									warn("");
								}}
							>
								先月の実績に戻す
							</Button>
						)}
					</p>
				)}
				<div className="grid gap-3 sm:grid-cols-2">
					<label>
						月の手取り（円）
						<input
							className={field}
							required
							inputMode="numeric"
							name="income"
							value={current.income}
							onChange={(e) => change({ ...current, income: e.target.value })}
						/>
					</label>
					<label>
						月の生活費（円）
						<input
							className={field}
							required
							inputMode="numeric"
							name="living"
							value={current.living}
							onChange={(e) => change({ ...current, living: e.target.value })}
						/>
					</label>
					<label>
						月の元本返済（円、返済なしは0）
						<input
							className={field}
							required
							inputMode="numeric"
							name="fixed"
							value={current.fixed}
							onChange={(e) => change({ ...current, fixed: e.target.value })}
						/>
					</label>
					<label>
						生活費の年上昇率（%）
						<input
							className={field}
							required
							type="number"
							name="inflation"
							min="-20"
							max="20"
							step="0.1"
							defaultValue="0"
						/>
					</label>
					<label>
						新たな積立分の年利（%）
						<input
							className={field}
							required
							type="number"
							name="growth"
							min="-20"
							max="20"
							step="0.1"
							defaultValue="0"
						/>
					</label>
				</div>
				<p>
					元本返済には上昇率を適用しません。目標額と確保済みの額は固定。年率は月換算し、マイナス残高に金利は付きません。入力は保存されません。
				</p>
				{error && <p role="alert">{error}</p>}
				<Button type="submit">期限まで試算</Button>
			</form>
			{input && <Outlook funds={funds} input={input} />}
		</div>
	);
}
function need(g: Funds["goals"][number]) {
	if (!g.status) return "要確認";
	if (!g.status.missing) return "準備完了";
	const pace = g.status.monthly === null ? "期限到来" : `月${yen(String(g.status.monthly))}`;
	return `あと${yen(String(g.status.missing))} ・ ${pace}`;
}
export function LifePlan({ funds, previous }: { funds: Funds; previous: Previous }) {
	if (!funds.goals.length) return null;
	return (
		<details className="min-w-0 rounded-2xl border bg-card p-4 text-sm">
			<summary className="cursor-pointer text-base font-bold">ライフプラン・将来の試算</summary>
			<ol className="my-4 border-l-2 pl-4">
				{timeline(funds.goals).map((y) => (
					<li className="mb-4" key={y.year}>
						<div className="flex flex-wrap justify-between gap-2 font-bold">
							<span>
								{y.year}年 ・ {y.items.length}件
							</span>
							<span>合計 {yen(y.total)}</span>
						</div>
						{y.items.map((g) => (
							<div className="flex justify-between gap-2 mt-1" key={g.id}>
								<span className="break-all">
									{Number(g.month.slice(-2))}月　{g.name}
								</span>
								<span className="text-right">
									{yen(String(g.yen))}
									<br />
									{need(g)}
								</span>
							</div>
						))}
					</li>
				))}
			</ol>
			{funds.monthly === null ? (
				<p>各目的の今月分を確定すると試算できます。</p>
			) : (
				<Scenario funds={funds} previous={previous} />
			)}
		</details>
	);
}
