import { useState } from "react";
import { type Bucket, type Portfolio, allocationShares } from "../application/assets";
import { Button } from "./ui/button";

export function yen(value: string | bigint | null | undefined) {
	return value == null ? "未確認" : `${BigInt(value).toLocaleString("ja-JP")}円`;
}
export function monthLabel(key: string) {
	return `${key.slice(0, 4)}年${Number(key.slice(5))}月`;
}
export function colors(labels: string[]) {
	const palette = ["mint", "gold", "blue", "iris", "coral", "aqua", "olive", "clay", "slate"];
	return (name: string) =>
		`var(--color-chart-${palette[labels.indexOf(name) % palette.length] ?? "slate"})`;
}
export function Breakdown({
	items,
	color,
	ratio = false,
}: { items: Bucket; color: (name: string) => string; ratio?: boolean }) {
	const shares = ratio ? allocationShares(items) : undefined;
	return (
		<dl className="min-w-0 flex-1 divide-y text-sm">
			{items.map((item) => (
				<div key={item.name} className="flex items-center justify-between gap-2 py-2">
					<dt className="flex items-center gap-2">
						<svg aria-hidden="true" width="10" height="10" className="shrink-0">
							<circle cx="5" cy="5" r="5" fill={color(item.name)} />
						</svg>
						{item.name}
					</dt>
					<dd className="text-right font-semibold">
						{yen(item.yen)}
						{shares?.has(item.name) && (
							<span className="ml-2 inline-block min-w-12 text-xs font-normal text-muted-foreground">
								{shares.get(item.name)?.toFixed(1)}%
							</span>
						)}
					</dd>
				</div>
			))}
		</dl>
	);
}
function Ring({ items, color }: { items: Bucket; color: (name: string) => string }) {
	const total = items.reduce((sum, item) => sum + Number(item.yen), 0);
	if (total <= 0)
		return <p className="text-sm text-muted-foreground">配分を表示できる資産がありません。</p>;
	let start = 0;
	return (
		<div className="relative mx-auto size-40 shrink-0">
			<svg viewBox="0 0 120 120" aria-hidden="true" className="size-full -rotate-90">
				{items.map((item) => {
					const width = (Number(item.yen) * 100) / total;
					const offset = start;
					start += width;
					return (
						<circle
							key={item.name}
							cx="60"
							cy="60"
							r="50"
							pathLength="100"
							strokeWidth="17"
							fill="none"
							stroke={color(item.name)}
							strokeDasharray={`${width} ${100 - width}`}
							strokeDashoffset={-offset}
						/>
					);
				})}
			</svg>
			<div className="absolute inset-0 flex flex-col items-center justify-center text-xs text-muted-foreground">
				総資産
				<strong className="mt-0.5 text-base text-foreground">{compact(total)}</strong>
			</div>
		</div>
	);
}
const shortYen = new Intl.NumberFormat("ja-JP", { notation: "compact", maximumFractionDigits: 1 });
export const compact = (n: number) => `${shortYen.format(n)}円`;
const fields = { category: "種類", plan: "制度", liquid: "流動性", holder: "名義" } as const;
export function Allocation({ data }: { data: Portfolio }) {
	const [field, choose] = useState<keyof typeof fields>("category");
	const s = data.summary;
	const items = [...s[field]].sort((a, b) => Number(b.yen) - Number(a.yen));
	const color = colors(field === "category" ? data.categories : items.map((i) => i.name));
	const holder = field === "holder";
	return (
		<section className="min-w-0 space-y-4 rounded-3xl border bg-card p-5">
			<h2 className="font-bold">{holder ? "名義別の純資産" : "資産配分"}</h2>
			<div className="flex flex-wrap gap-1">
				{(Object.keys(fields) as (keyof typeof fields)[]).map((k) => (
					<Button
						key={k}
						aria-pressed={field === k}
						variant={field === k ? "default" : "ghost"}
						className="px-3"
						onClick={() => choose(k)}
					>
						{fields[k]}
					</Button>
				))}
			</div>
			{!holder && <Ring items={items} color={color} />}
			<Breakdown items={items} color={color} ratio={!holder} />
			<p className="text-xs text-muted-foreground">
				{holder ? "名義ごとに負債を引いた額です。" : "負債は配分に含めていません。"}
			</p>
		</section>
	);
}
