import { useState } from "react";
import type { Portfolio, Summary } from "../application/assets";
import { Button } from "./ui/button";
function yen(value: string | null | undefined) {
	return value == null ? "未確認" : `${BigInt(value).toLocaleString("ja-JP")}円`;
}
function Trend({ rows }: { rows: Summary["trend"] }) {
	const points = rows.slice().reverse();
	const values = points.map((p) => Number(p.net));
	const min = Math.min(...values, 0);
	const span = Math.max(...values, 0) - min || 1;
	const y = (n: number) => 94 - (88 * (n - min)) / span;
	const base = y(0);
	return (
		<details className="rounded-2xl border bg-card p-4" open>
			<summary className="cursor-pointer font-semibold">純資産の推移（12か月）</summary>
			<svg
				aria-hidden="true"
				viewBox="0 0 300 100"
				className="mx-auto max-h-48 w-full text-primary"
			>
				<path d={`M0 ${base}H300`} stroke="currentColor" opacity=".4" />
				{points.map((p, i) =>
					p.net === null ? null : (
						<rect
							key={p.month}
							x={5 + 25 * i}
							y={Math.min(base, y(Number(p.net)))}
							rx="2"
							width="15"
							height={Math.max(1, Math.abs(y(Number(p.net)) - base))}
							fill="currentColor"
							opacity={p.complete ? 1 : 0.45}
						/>
					),
				)}
			</svg>
			<div className="flex justify-between text-xs text-muted-foreground">
				<span>{points[0]?.month}</span>
				<span>薄い棒は暫定</span>
				<span>{rows[0]?.month}</span>
			</div>
			<details className="mt-3">
				<summary className="cursor-pointer text-sm">月ごとの金額</summary>
				{rows.map((p) => (
					<p key={p.month} className="mt-2 flex justify-between text-sm">
						<span>{p.month}</span>
						{p.net && !p.complete ? "暫定 " : ""}
						{yen(p.net)}
					</p>
				))}
			</details>
		</details>
	);
}
const fields = { category: "種類", plan: "制度", liquid: "流動性", holder: "名義" } as const;
function Groups({ data }: { data: Summary }) {
	const [key, choose] = useState<keyof typeof fields>("liquid");
	return (
		<section className="rounded-2xl border bg-card p-4">
			<h3 className="font-bold">{key === "holder" ? "純資産の内訳" : "資産の内訳"}</h3>
			<div className="my-2 flex flex-wrap">
				{(Object.keys(fields) as (keyof typeof fields)[]).map((k) => (
					<Button
						key={k}
						className="px-3"
						aria-pressed={key === k}
						variant={k === key ? "default" : "ghost"}
						onClick={() => choose(k)}
					>
						{fields[k]}
					</Button>
				))}
			</div>
			{data[key].map((p) => (
				<div key={p.name} className="flex justify-between gap-2 py-1">
					<span>{p.name}</span>
					<span className="font-semibold">{yen(p.yen)}</span>
				</div>
			))}
		</section>
	);
}
export function Dashboard({
	data,
	history,
}: { data: Portfolio; history: (a: Portfolio["accounts"][number]) => React.ReactNode }) {
	const s = data.summary;
	const latest = s.trend[0];
	return (
		<div className="grid gap-4">
			<section className="rounded-3xl bg-highlight p-5">
				{s.invalid.length > 0 && (
					<p role="alert">
						要訂正　資産・負債の符号が異なるため集計から除外しました（
						{data.accounts
							.filter((a) => a.profile)
							.filter((a) => s.invalid.includes(a.id))
							.map((a) => a.name)
							.join("、")}
						）
					</p>
				)}
				<h2 className="font-semibold">
					家族の純資産 {latest?.net && !latest.complete && "（暫定）"}
				</h2>
				<p className="mt-2 text-3xl font-bold">{yen(latest?.net)}</p>
				<p className="my-2 text-sm">
					{s.delta === null
						? "前月差は両月の確認後に表示"
						: `前月差 ${BigInt(s.delta) > 0 ? "+" : ""}${yen(s.delta)}`}
				</p>
				<dl className="mt-4 grid gap-2 border-t pt-3 sm:grid-cols-3">
					{(
						[
							["総資産", s.total],
							["負債", s.liability],
							["すぐ使える額", s.ready],
						] as const
					).map(([label, value]) => (
						<div key={label} className="flex justify-between sm:block">
							<dt className="text-sm">{label}</dt>
							<dd className="font-bold">{yen(latest?.net == null ? null : value)}</dd>
						</div>
					))}
				</dl>
			</section>
			<p className="text-sm">
				今月確認した口座 {latest?.confirmed} / {s.count}
				　未確認分は前回額を使い、未記録分は合計から除きます。
			</p>
			{latest?.net != null && (
				<>
					<Trend rows={s.trend} />
					<Groups data={s} />
				</>
			)}
			<h2 className="font-bold">家族の口座</h2>
			{data.accounts.some((a) => !a.profile) && (
				<p className="rounded-xl bg-warm p-4 text-warm-ink">
					以前MCPで登録した口座があります。「登録・まとめて更新」から家族に共有できます。
				</p>
			)}
			{!data.accounts.length && <p>「登録・まとめて更新」から口座を追加できます。</p>}
			{data.accounts
				.filter((a) => a.profile)

				.map((a) => (
					<div className="rounded-2xl border bg-card p-4" key={a.id}>
						<p className="text-sm text-muted-foreground">
							{[a.profile?.holder, a.profile?.bank, a.profile?.included ? "" : "集計対象外"]
								.filter(Boolean)
								.join(" ・ ")}
						</p>
						{history(a)}
					</div>
				))}
		</div>
	);
}
