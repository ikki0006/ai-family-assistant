import type { Portfolio } from "../application/assets";
import { Allocation, yen } from "./asset-charts";
import { Trend } from "./asset-trend";
import { Mascot } from "./mascot";
export function Dashboard({
	funds,
	data,
	children,
	history,
}: {
	children: React.ReactNode;
	funds: React.ReactNode;
	data: Portfolio;
	history: (a: Portfolio["accounts"][number]) => React.ReactNode;
}) {
	const s = data.summary;
	const latest = s.trend[0];
	return (
		<div className="grid min-w-0 grid-cols-1 gap-4">
			<section className="overflow-hidden rounded-3xl border bg-card">
				{s.invalid.length > 0 && (
					<p role="alert" className="bg-warm p-4 text-warm-ink">
						要訂正　資産・負債の符号が異なるため集計から除外しました（
						{data.accounts
							.filter((a) => s.invalid.includes(a.id))
							.map((a) => a.name)
							.join("、")}
						）
					</p>
				)}
				<div className="relative isolate flex min-h-37 flex-col justify-center bg-highlight px-5 py-4 pr-[34%] text-highlight-ink sm:pl-7">
					<div className="meadow pointer-events-none absolute bottom-0 right-0 -z-10 aspect-[430/234] w-[45%] max-w-68">
						<Mascot
							pose="success"
							className="absolute bottom-[8%] left-[61%] w-[52%] -translate-x-1/2"
						/>
					</div>
					<h2 className="text-sm font-bold text-highlight-label">
						家族の純資産 {latest?.net && !latest.complete && "（暫定）"}
					</h2>
					<p className="mt-1 text-[clamp(1.35rem,6vw,2.25rem)] font-bold tracking-tight">
						{yen(latest?.net)}
					</p>
					<p className="my-2 text-sm">
						{s.delta === null
							? "前月差は両月の確認後に表示"
							: `前月差 ${BigInt(s.delta) > 0 ? "+" : ""}${yen(s.delta)}`}
					</p>
				</div>
				<dl className="grid gap-2 p-5 sm:grid-cols-3 sm:px-7">
					{(
						[
							["総資産", s.total],
							["負債", s.liability],
							["すぐ使える額", s.ready],
						] as const
					).map(([label, value]) => (
						<div key={label} className="flex justify-between sm:block">
							<dt className="text-sm text-muted-foreground">{label}</dt>
							<dd className="font-bold">{yen(latest?.net == null ? null : value)}</dd>
						</div>
					))}
				</dl>
				<div className="mx-5 mb-4 flex flex-wrap items-center gap-x-4 gap-y-1 border-t pt-3 text-sm sm:mx-7">
					<span className="font-semibold">
						今月の確認 {latest?.confirmed ?? 0} / {s.count} 口座
					</span>
					{s.count > 0 && !latest?.complete && (
						<span className="text-xs text-muted-foreground">
							未確認分は前回額を使い、未記録分は除きます。
						</span>
					)}
				</div>
			</section>
			{funds}
			{s.weekly && <Weekly week={s.weekly} />}
			{s.count > 0 && (
				<div className="grid min-w-0 grid-cols-1 items-start gap-4 md:grid-cols-2">
					<Trend data={data} />
					<Allocation data={data} />
				</div>
			)}
			{children}
			<h2 className="font-bold">家族の口座</h2>
			{!data.accounts.length && <p>「登録・まとめて更新」から口座を追加できます。</p>}
			{data.accounts.map((a) => (
				<div className="rounded-2xl border bg-card p-4" key={a.id}>
					<p className="text-sm text-muted-foreground">
						{[a.profile.holder, a.profile.bank, a.profile.included ? "" : "集計対象外"]
							.filter(Boolean)
							.join(" ・ ")}
					</p>
					{history(a)}
				</div>
			))}
		</div>
	);
}

function Weekly({ week: w }: { week: NonNullable<Portfolio["summary"]["weekly"]> }) {
	const { current: c, previous: p, delta } = w;
	const time =
		c.observed &&
		new Date(c.observed).toLocaleTimeString("ja-JP", {
			timeZone: "Asia/Tokyo",
			hour: "2-digit",
			minute: "2-digit",
		});
	return (
		<section className="space-y-3 rounded-3xl border bg-card p-5 sm:px-7">
			<h2 className="font-bold">Moneytree連携分の週次比較</h2>
			<p className="text-sm">
				{c.day}（日）{time && ` 最終取得 ${time}（日本時間）`}
				<br />
				取得済み {c.count} / {w.count} 口座　未確認 {c.missing}　対象外 {w.excluded}
			</p>
			<dl className="grid gap-2 sm:grid-cols-3">
				{[
					[`連携分の合計${c.missing ? "（取得分）" : ""}`, yen(c.net)],
					[`すぐ使える額${c.unknown || c.missing ? "（既知分）" : ""}`, yen(c.ready)],
					["前週差", delta === null ? "比較待ち" : (BigInt(delta) > 0 ? "+" : "") + yen(delta)],
				].map(([label, value]) => (
					<div key={label} className="flex justify-between sm:block">
						<dt className="text-sm text-muted-foreground">{label}</dt>
						<dd className="font-bold">{value}</dd>
					</div>
				))}
			</dl>
			<div className="space-y-1 text-sm text-muted-foreground">
				<p>現在の対象口座で比較（前週 {p.day}）</p>
				{delta === null && (
					<p>同じ口座設定で両週の記録がそろうと比較できます。前週の未確認は{p.missing}件です。</p>
				)}
				{c.unknown > 0 && <p>流動性が未確認の口座が{c.unknown}件あります。</p>}
				{c.unverified > 0 && (
					<p>金融機関の更新日時が不明な{c.unverified}件は取得時点の記録です。</p>
				)}
			</div>
		</section>
	);
}
