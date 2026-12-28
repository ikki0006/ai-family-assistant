import type { ReleaseComparison, ReleaseStats } from "../application/briefings";

function finding({ status, minimum, current, previous }: ReleaseComparison) {
	const reason = {
		waiting: "比較する2つの版の記録が必要です。",
		small: `判定できた依頼が各版${minimum}件以上必要です。`,
		changed: "モデルまたは判定条件が異なります。",
		overlap: "2つの版の利用期間が重なっています。",
		incomplete: "判定待ち・結果不明の依頼があります。",
		comparable: "",
	}[status];
	if (reason || !current || !previous) return `効果は未判定です。${reason}`;
	const delta = 100 * (current.missed / current.evaluated - previous.missed / previous.evaluated);
	const change = delta === 0 ? "変化なし" : `${delta > 0 ? "+" : ""}${delta.toFixed(1)}ポイント`;
	return `対応漏れの疑いがある割合は前回比で${change}。改修の効果を保証するものではありません。`;
}

function cost(row: ReleaseStats) {
	if (!row.priced) return row.calls || row.unmetered ? "不明" : "—";
	const amount = `$${(row.nanoUsd / 1e9).toFixed(5)}`;
	return row.calls !== row.priced || row.unmetered ? (
		<>
			{amount}
			<br />
			一部不明
		</>
	) : (
		amount
	);
}
const fields = [
	["漏れ / 判定済み", (s: ReleaseStats) => `${s.missed} / ${s.evaluated}`],
	[
		"漏れの割合",
		(s: ReleaseStats) => (s.evaluated ? `${((s.missed * 100) / s.evaluated).toFixed(1)}%` : "—"),
	],
	["判定待ち", (s: ReleaseStats) => s.pending],
	["結果不明", (s: ReleaseStats) => s.unknown],
	["不要 / 再確認", (s: ReleaseStats) => `${s.dismissed} / ${s.confirmations}`],
	["AI呼び出し", (s: ReleaseStats) => (s.unmetered ? `${s.calls}回以上` : `${s.calls}回`)],
	["概算費用", cost],
	[
		"1件あたり",
		(s: ReleaseStats) =>
			s.priced && s.priced === s.calls && !s.unmetered && !s.unknown && !s.pending && s.evaluated
				? `$${(s.nanoUsd / 1e9 / s.evaluated).toFixed(5)}`
				: "—",
	],
] as const;

export function ReleaseReview({ comparison: c }: { comparison: ReleaseComparison | null }) {
	return (
		<section aria-label="配備版の比較" className="mt-4 space-y-3 border-t pt-4 text-sm">
			<h2 className="font-bold">配備版の比較（過去30日）</h2>
			{!c ? (
				<p>配備版の記録を取得できませんでした。</p>
			) : (
				<>
					<p className="rounded-xl bg-secondary p-3">{finding(c)}</p>
					{(c.current || c.previous) && (
						<table className="w-full table-fixed text-right tabular-nums">
							<thead>
								<tr>
									<th scope="col" className="w-2/5 text-left">
										単発通知
									</th>
									<th scope="col">
										前の版
										<br />
										<code className="text-xs font-normal text-muted-foreground">
											{c.previous?.release.slice(0, 8) ?? "—"}
										</code>
									</th>
									<th scope="col">
										現在の版
										<br />
										<code className="text-xs font-normal text-muted-foreground">
											{c.active.slice(0, 8)}
										</code>
									</th>
								</tr>
							</thead>
							<tbody>
								{fields.map(([label, value]) => (
									<tr key={label} className="border-t">
										<th scope="row" className="py-2 text-left font-normal">
											{label}
										</th>
										<td>{c.previous ? value(c.previous) : "—"}</td>
										<td className="font-semibold">{c.current ? value(c.current) : "—"}</td>
									</tr>
								))}
							</tbody>
						</table>
					)}
					<p className="text-muted-foreground">
						版を特定できた依頼のうち、現在の版と直近の別の版を表示します。「不要」は家族の反応です。費用は宛先判定と返信で使用量を取得できた分の合計です。
					</p>
				</>
			)}
		</section>
	);
}
