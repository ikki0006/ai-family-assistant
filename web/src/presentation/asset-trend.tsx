import { useState } from "react";
import type { Period, Portfolio } from "../application/assets";
import { Breakdown, colors, compact, monthLabel, yen } from "./asset-charts";
import { Button } from "./ui/button";

const modes = { net: "純資産", stack: "種類別", account: "口座別" };
type Mode = keyof typeof modes;
function point(p: Period, mode: Mode, id: string | undefined) {
	const account = p.balances.find((b) => b.id === id);
	const segments = mode === "stack" ? p.category : [];
	const total = segments.reduce((sum, v) => sum + BigInt(v.yen), 0n);
	const amount = mode === "stack" && p.net !== null ? String(total) : p.net;
	return {
		month: p.month,
		segments,
		complete: mode === "account" ? !!account?.confirmed : p.complete,
		value: mode === "account" ? (account?.yen ?? null) : amount,
	};
}
type Point = ReturnType<typeof point>;
function scale(rows: Point[]) {
	const amounts = rows.map((r) => Number(r.value));
	const max = Math.max(0, ...amounts);
	const min = Math.min(0, ...amounts);
	const span = max - min || 1;
	return { min, max, zero: (100 * max) / span, height: (v: number) => (100 * v) / span };
}
function Column({
	item,
	axis,
	color,
}: { item: Point; axis: ReturnType<typeof scale>; color: (name: string) => string }) {
	const n = Number(item.value);
	let top = axis.zero;
	if (item.value === null)
		return <circle cx="10" cy={axis.zero} r="1.6" fill="currentColor" opacity=".32" />;
	if (!n) return <path d={`M4 ${axis.zero}h12`} stroke="currentColor" strokeWidth="2" />;
	if (!item.segments.length)
		return (
			<rect
				x="3"
				width="14"
				rx="2"
				y={axis.zero - axis.height(Math.max(n, 0))}
				height={axis.height(Math.abs(n))}
				fill={n < 0 ? "var(--color-chart-coral)" : "currentColor"}
			/>
		);
	return (
		<>
			{item.segments.map((segment) => {
				const h = axis.height(Number(segment.yen));
				top -= h;
				return (
					<rect x="3" width="14" key={segment.name} y={top} height={h} fill={color(segment.name)} />
				);
			})}
		</>
	);
}
function Bars({
	rows,
	annual,
	selected,
	select,
	color,
}: {
	rows: Point[];
	annual: boolean;
	selected: string;
	select: (key: string) => void;
	color: (name: string) => string;
}) {
	const axis = scale(rows);
	return (
		<div>
			<div className="mb-1 text-xs text-muted-foreground">{compact(axis.max)}</div>
			<div className="flex border-t border-dashed">
				{rows.map((r) => {
					const active = selected === r.month;
					const label = monthLabel(r.month);
					return (
						<button
							type="button"
							key={r.month}
							aria-pressed={active}
							aria-label={`${label} ${r.value !== null && !r.complete ? "暫定 " : ""}${yen(r.value)}`}
							onClick={() => select(r.month)}
							className="min-w-0 flex-1 rounded-lg text-primary hover:bg-muted aria-pressed:bg-secondary"
						>
							<svg
								aria-hidden="true"
								viewBox="0 -4 20 108"
								preserveAspectRatio="none"
								className="mx-auto h-40 w-full max-w-12"
							>
								<path
									d={`M0 ${axis.zero}H20`}
									stroke="currentColor"
									opacity=".24"
									strokeWidth=".5"
								/>
								<g opacity={r.complete ? 1 : 0.45}>
									<Column item={r} axis={axis} color={color} />
								</g>
							</svg>
							<span className={active ? "text-xs font-bold" : "text-xs text-muted-foreground"}>
								{annual ? r.month.slice(0, 4) : Number(r.month.slice(5))}
							</span>
						</button>
					);
				})}
			</div>
			<div className="mt-2 flex flex-wrap justify-between gap-1 text-xs text-muted-foreground">
				<span>
					{axis.min < 0 ? compact(axis.min) : "0円"} 〜 {compact(axis.max)}
				</span>
				<span>薄い棒は暫定・点は未記録</span>
			</div>
		</div>
	);
}

export function Trend({ data }: { data: Portfolio }) {
	const [annual, setAnnual] = useState(false);
	const [mode, setMode] = useState<Mode>("net");
	const [id, setId] = useState("");
	const [key, select] = useState("");
	const accounts = data.accounts.filter((a) => a.profile.included);
	const account = accounts.find((a) => a.id === id) ?? accounts[0];
	const source = annual ? data.summary.annual : data.summary.trend;
	const rows = source.map((row) => point(row, mode, account?.id)).reverse();
	const selected = rows.find((p) => p.month === key) ?? rows.at(-1);
	const color = colors(data.categories);
	if (!selected) return null;
	return (
		<section className="min-w-0 space-y-4 rounded-3xl border bg-card p-5">
			<div className="flex flex-wrap items-center justify-between gap-1">
				<h2 className="font-bold">資産の推移</h2>
				<div className="flex rounded-full bg-muted">
					{[false, true].map((year) => (
						<Button
							key={String(year)}
							aria-pressed={annual === year}
							onClick={() => {
								select("");
								setAnnual(year);
							}}
							variant="ghost"
							className="min-h-10 px-3 aria-pressed:bg-secondary aria-pressed:text-primary"
						>
							{year ? "年別" : "月別"}
						</Button>
					))}
				</div>
			</div>
			<div className="flex flex-wrap gap-1">
				{(Object.keys(modes) as Mode[]).map((k) => (
					<Button
						key={k}
						aria-pressed={k === mode}
						onClick={() => setMode(k)}
						className="px-3"
						variant={mode === k ? "default" : "ghost"}
					>
						{modes[k]}
					</Button>
				))}
			</div>
			{mode === "account" && (
				<select
					aria-label="推移を確認する口座"
					className="min-h-11 w-full rounded-xl border bg-background px-2"
					value={account?.id}
					onChange={(e) => setId(e.target.value)}
				>
					{accounts.map((a) => (
						<option key={a.id} value={a.id}>
							{[a.name, a.profile.holder, a.profile.bank].filter(Boolean).join(" ・ ")}
						</option>
					))}
				</select>
			)}
			<div aria-live="polite" className="flex flex-wrap items-baseline justify-between gap-x-2">
				<span className="text-sm text-muted-foreground">
					{monthLabel(selected.month)}
					{mode === "stack" ? " 総資産" : ""}
				</span>
				<strong className="text-xl">
					{selected.value !== null && !selected.complete && "暫定 "}
					{yen(selected.value)}
				</strong>
			</div>
			<Bars rows={rows} annual={annual} selected={selected.month} select={select} color={color} />
			{mode === "stack" && <Breakdown items={selected.segments} color={color} />}
			<p className="text-xs text-muted-foreground">
				{annual
					? "過去5年の年末残高。今年は今月時点です。"
					: "直近12か月の月末残高。今月は最新の記録です。"}
				棒を選ぶと金額を確認できます。
			</p>
			<details>
				<summary className="cursor-pointer text-sm font-semibold text-primary">
					{annual ? "年ごとの金額" : "月ごとの金額"}
				</summary>
				{rows
					.slice()
					.reverse()
					.map((p) => (
						<p key={p.month} className="mt-2 flex justify-between text-sm">
							<span>{monthLabel(p.month)}</span>
							<span>
								{p.value !== null && !p.complete ? "暫定 " : ""}
								{yen(p.value)}
							</span>
						</p>
					))}
			</details>
		</section>
	);
}

export function MiniTrend({ rows }: { rows: Period[] }) {
	const items = rows.map((r) => point(r, "net", undefined)).reverse();
	const axis = scale(items);
	return (
		<figure className="px-5 pt-3 sm:px-7">
			<div className="flex h-12 text-primary" aria-hidden="true">
				{items.map((item) => (
					<svg
						key={item.month}
						aria-hidden="true"
						className="min-w-0 flex-1"
						viewBox="0 0 20 100"
						preserveAspectRatio="none"
						opacity={item.complete ? 1 : 0.35}
					>
						<Column item={item} axis={axis} color={() => "currentColor"} />
					</svg>
				))}
			</div>
			<figcaption className="flex justify-between mt-1 text-xs text-muted-foreground">
				<span>純資産の推移（直近{rows.length}か月）</span>
				<span>薄色は暫定</span>
			</figcaption>
		</figure>
	);
}
