import { Link } from "@tanstack/react-router";
import type { Portfolio } from "../application/assets";
import { Allocation, monthLabel, yen } from "./asset-charts";
import { MiniTrend, Trend } from "./asset-trend";
import { Mascot } from "./mascot";
const card = "block min-w-0 rounded-2xl border bg-card p-4 space-y-2 hover:border-primary";
function Monthly({ data }: { data: Portfolio }) {
	const row = data.household?.[0];
	const result = row?.result;
	return (
		<Link to="/" search={{ view: "household" }} className={card}>
			<h2 className="flex items-center justify-between font-bold">
				先月の家計<span className="text-sm text-primary">家計を見る →</span>
			</h2>
			{row && (
				<p className="text-xs text-muted-foreground">
					{monthLabel(row.month)}
					{row.draft && result ? "・自動集計" : ""}
				</p>
			)}
			{result ? (
				<div className="grid grid-cols-2 gap-2 text-sm">
					<p>
						貯蓄額<strong className="block break-all text-xl">{yen(String(result.savings))}</strong>
					</p>
					<p>
						貯蓄率
						<strong className="block text-xl">
							{result.rate === null ? "算出対象外" : `${result.rate}%`}
						</strong>
					</p>
					<p className="col-span-2 border-t pt-2">
						元本返済後の積立余力　
						<strong>{row.available == null ? "返済額を確認" : yen(row.available)}</strong>
						{row.difference != null && BigInt(row.difference) < 0 && (
							<span className="block">毎月の目安まであと{yen(-BigInt(row.difference))}</span>
						)}
					</p>
				</div>
			) : (
				<p className="text-sm">
					{row?.draft
						? "Moneytreeの家計案を確認できます"
						: "銀行の同期後に自動集計します。手入力もできます。"}
				</p>
			)}
		</Link>
	);
}
function Reserved({ funds }: { funds: Portfolio["funds"] }) {
	const rows = funds.deposits;
	if (!funds.goals.length || !rows.length) return null;
	if (funds.monthly === null || rows.some((d) => d.free === null || d.free < 0))
		return (
			<p className="px-5 pb-3 text-sm sm:px-7">積み立て用の預金は残高・配分の確認待ちです。</p>
		);
	const held = rows.reduce((s, d) => s + BigInt(d.reserved), 0n);
	const free = rows.reduce((s, d) => s + BigInt(d.free ?? 0), 0n);
	return (
		<p className="mx-5 mb-3 rounded-xl bg-muted p-3 text-sm sm:mx-7">
			積立対象の円預金　確保済み {yen(held)} ・ 未配分 {yen(free)}（生活費を含む）
		</p>
	);
}
function Goals({ funds }: { funds: Portfolio["funds"] }) {
	const goals = [...funds.goals].sort((a, b) => a.month.localeCompare(b.month));
	return (
		<Link to="/" search={{ view: "future" }} className={card}>
			<h2 className="flex items-center justify-between font-bold">
				将来の準備<span className="text-sm text-primary">計画を見る →</span>
			</h2>
			{goals.length === 0 ? (
				<p className="text-sm">教育費や家の修繕費など、目的を決めて積み立てる</p>
			) : (
				<>
					{goals.slice(0, 3).map((g) => (
						<div key={g.id} className="text-sm">
							<div className="flex justify-between gap-2">
								<span className="truncate">{g.name}</span>
								<span className="shrink-0">
									{g.status ? `${(BigInt(g.status.held) * 100n) / BigInt(g.yen)}%` : "今月分を確認"}
								</span>
							</div>
							{g.status && (
								<progress
									className="goal-progress w-full h-2"
									aria-label={g.name}
									value={g.status.held}
									max={g.yen}
								/>
							)}
						</div>
					))}
					{goals.length > 3 && <p className="text-sm">ほか{goals.length - 3}件</p>}
					<p className="border-t pt-2 text-sm">
						来月からの積立目安　
						<strong>{funds.monthly === null ? "確認待ち" : `${yen(funds.monthly)} / 月`}</strong>
					</p>
					{goals.some((g) => g.status?.monthly === null) && (
						<p className="text-sm">期限を迎えた不足分は別途ご確認ください。</p>
					)}
				</>
			)}
		</Link>
	);
}
function Review({ review }: { review: Portfolio["review"] }) {
	if (!review) return null;
	const fund = review.topic === "fund";
	return (
		<Link
			to="/"
			search={{ view: fund ? "future" : "household" }}
			className="block space-y-2 break-all rounded-2xl bg-secondary p-4"
		>
			<h2 className="font-bold">くろひつじから今月の提案</h2>
			<h3 className="font-semibold">{review.title}</h3>
			<p className="text-sm">{review.reason}</p>
			<p className="text-sm font-semibold">{review.action}</p>
			<span className="block text-right text-primary text-sm">
				{fund ? "計画" : "家計"}を確認 →
			</span>
		</Link>
	);
}
export function Dashboard({ data }: { data: Portfolio }) {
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
				{s.trend.filter((m) => m.net !== null).length > 1 && <MiniTrend rows={s.trend} />}
				<dl className="grid gap-2 p-5 sm:grid-cols-3 sm:px-7">
					{(
						[
							["総資産", s.total],
							["負債", s.liability],
							["すぐ引き出せる額（積立分を含む）", s.ready],
						] as const
					).map(([label, value]) => (
						<div key={label} className="flex flex-wrap justify-between sm:block">
							<dt className="text-sm text-muted-foreground">{label}</dt>
							<dd className="font-bold">{yen(latest?.net == null ? null : value)}</dd>
						</div>
					))}
				</dl>
				{data.funds && <Reserved funds={data.funds} />}
				<div className="mx-5 mb-4 flex flex-wrap items-center gap-x-4 gap-y-1 border-t pt-3 text-sm sm:mx-7">
					<span className="font-semibold">
						今月の確認 {latest?.confirmed ?? 0} / {s.count} 口座
					</span>
					<Link
						to="/"
						search={{ view: "accounts" }}
						className="ml-auto flex items-center min-h-11 font-semibold text-primary"
					>
						{data.accounts.length ? "口座を見る →" : "口座を追加 →"}
					</Link>
					{s.count > 0 && !latest?.complete && (
						<span className="text-xs text-muted-foreground">
							未確認分は前回額を使い、未記録分は除きます。
						</span>
					)}
				</div>
			</section>
			<div className="grid gap-4 sm:grid-cols-2">
				<Monthly data={data} />
				{data.funds && <Goals funds={data.funds} />}
			</div>
			<Review review={data.review} />
		</div>
	);
}
export function AccountAnalysis({ data }: { data: Portfolio }) {
	const s = data.summary;
	return (
		<>
			{s.weekly && <Weekly week={s.weekly} />}
			{s.count > 0 && (
				<div className="grid min-w-0 grid-cols-1 items-start gap-4 md:grid-cols-2">
					<Trend data={data} />
					<Allocation data={data} />
				</div>
			)}
		</>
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
