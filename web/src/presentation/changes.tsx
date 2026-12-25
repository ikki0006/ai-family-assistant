import { changes } from "../domain/changes";
export function Changes({
	previous,
	current,
	version,
}: { previous: string; current: string; version: number }) {
	const rows = changes(previous, current);
	const added = rows.filter((row) => row.kind === "added").length;
	return (
		<details className="rounded-xl border text-sm">
			<summary className="cursor-pointer px-4 py-3 font-semibold">
				第{version - 1}版からの変更
				<span className="ml-3 text-primary">追加 {added}</span>
				<span className="ml-2 text-warm-ink">削除 {rows.length - added}</span>
			</summary>
			{!rows.length && <p className="px-4 pb-3">本文に変更はありません。</p>}
			{rows.map((row) => (
				<div
					key={`${row.kind}-${row.line}`}
					className={`flex gap-3 px-4 py-2 last:rounded-b-xl ${row.kind === "added" ? "bg-secondary text-primary" : "bg-warm text-warm-ink"}`}
				>
					<span className="min-w-10 shrink-0 font-mono tabular-nums">
						{row.kind === "added" ? "+" : "−"} {row.line}
					</span>
					<span className="whitespace-pre-wrap [overflow-wrap:anywhere]">
						{row.text || "（空行）"}
					</span>
				</div>
			))}
		</details>
	);
}
