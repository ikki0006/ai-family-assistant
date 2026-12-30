import { useState } from "react";
import { type AssetApi, type Portfolio, amount } from "../application/assets";
import { monthLabel, yen } from "./asset-charts";
import { Button } from "./ui/button";

type Row = Portfolio["household"][number];
const field = "mt-1 min-h-11 w-full min-w-0 rounded-xl border bg-background px-3 text-base";
function read(data: FormData, key: string) {
	const s = String(data.get(key) ?? "").trim();
	return s ? amount(s) : null;
}
function DraftNote({ draft: d }: { draft: NonNullable<Row["draft"]> }) {
	const money = (n: number) => yen(String(n));
	return (
		<section className="space-y-2 rounded-xl bg-secondary p-3 text-sm">
			<h3 className="font-bold">Moneytree・{d.needsReview ? "要確認" : "自動集計"}</h3>
			<p>
				預金{d.accounts}口座の{d.count}件から作成。手取りのうち給与は{money(d.salary)}です。
			</p>
			<dl className="grid grid-cols-[1fr_auto] gap-1 tabular-nums">
				<dt>銀行の直接払い</dt>
				<dd className="text-right">{money(d.living)}</dd>
				<dt>ローンなどの利息</dt>
				<dd className="text-right">{money(d.interest)}</dd>
				<dt>カード引落</dt>
				<dd className="text-right">{money(d.cardPayments)}</dd>
				<dt className="font-bold">消費支出{d.needsReview ? "（暫定）" : ""}</dt>
				<dd className="text-right font-bold">{money(d.consumption)}</dd>
			</dl>
			<p>振替・投資など{d.excluded}件を除外。カードは引落月に計上し、利用明細は加算しません。</p>
			{d.summary !== null && d.summaryGap !== null && (
				<p>
					参考　Moneytreeの支出集計 {money(d.summary)}（消費支出との差 {money(d.summaryGap)}
					）。分類の違いがあるため加算しません。
				</p>
			)}
			{d.unresolved > 0 && (
				<p className="rounded-lg bg-warm p-2 text-warm-ink">
					未分類{d.unresolved}件（入金{money(d.unknownIn)}、出金{money(d.unknownOut)}
					）は未反映です。元の明細を確認してください。
				</p>
			)}
			<p>
				{d.needsReview
					? "未分類分を確認して家族全体の金額を確定してください。"
					: "現金や未連携口座の分は手動で補正できます。"}
				保存すると、この月の自動更新は止まります。
			</p>
		</section>
	);
}
function Totals({ row, monthly }: { row: Row; monthly: string | null }) {
	if (!row.result)
		return (
			<p className="text-sm text-muted-foreground">手取りと消費支出がそろうと収支を表示します。</p>
		);
	const { savings, rate } = row.result;
	return (
		<div className="space-y-1 rounded-xl bg-secondary p-3">
			<p className="text-sm">
				手取り {yen(String(row.income))} ・ 消費支出 {yen(String(row.consumption))}
			</p>
			<p className="flex flex-wrap justify-between gap-2 font-bold">
				<span>家計収支　{yen(String(savings))}</span>
				<span>貯蓄率　{rate === null ? "算出対象外" : `${rate}%`}</span>
			</p>
			<p className="text-sm">同月の純資産前月差　{yen(row.netChange)}（評価額の変化を含む）</p>
			<p className="font-bold">
				{row.available == null
					? "元本返済額を入力すると積立余力が分かります。"
					: `元本返済後の積立余力　${yen(row.available)}`}
			</p>
			{row.difference !== null && (
				<p className="text-sm">
					来月以降の積立目安 {yen(monthly)} と比べて {yen(row.difference)} の差（期限到来分を除く）
				</p>
			)}
		</div>
	);
}
function MonthlyTotals({ row, monthly }: { row: Row; monthly: string | null }) {
	return (
		<>
			{!row.draft?.needsReview && <Totals row={row} monthly={monthly} />}
			{row.draft && <DraftNote draft={row.draft} />}
			{!!row.direct?.length && (
				<div className="text-sm space-y-1">
					<h3 className="font-bold">銀行の直接払いの内訳（同期時点）</h3>
					{row.direct.map((p) => (
						<p key={p.name} className="flex justify-between tabular-nums">
							<span>{p.name}</span>
							{yen(String(p.yen))}
						</p>
					))}
				</div>
			)}
		</>
	);
}
export function Household({
	api,
	data,
	refresh,
}: { api: AssetApi; data: Portfolio; refresh: () => void }) {
	const [month, choose] = useState(data.household[0]?.month);
	const [dirty, change] = useState(false);
	const [busy, wait] = useState(false);
	const [error, warn] = useState("");
	const row = data.household.find((r) => r.month === month) ?? data.household[0];
	if (!row) return null;
	async function save(r: Row, form: FormData) {
		wait(true);
		warn("");
		try {
			const income = read(form, "income");
			const consumption = read(form, "consumption");
			if (
				r.version &&
				!window.confirm(
					r.draft
						? "家族全体の家計としてこの内容を確定しますか？ 確定後は同期で上書きされません。"
						: "この月の家計収支を上書きしますか？ 空欄にした金額は削除されます。",
				)
			)
				return;
			await api.change({
				type: "household",
				month: r.month,
				version: r.version,
				...(r.draft ? { fromBank: true } : {}),
				income,
				consumption,
				principal: read(form, "principal"),
			});
			change(false);
			refresh();
		} catch (e) {
			warn(e instanceof Error ? e.message : "保存できませんでした。");
		} finally {
			wait(false);
		}
	}
	return (
		<section className="space-y-3 rounded-2xl border bg-card p-4">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h2 className="font-bold">家計で残せたお金</h2>
				<select
					aria-label="家計収支の月"
					className="rounded-xl border bg-background px-2 min-h-11"
					disabled={busy}
					value={row.month}
					onChange={(e) => {
						if (dirty && !window.confirm("未保存の入力を破棄しますか？")) return;
						change(false);
						choose(e.target.value);
						warn("");
					}}
				>
					{data.household.map((m) => (
						<option key={m.month} value={m.month}>
							{monthLabel(m.month)}{" "}
							{m.draft ? (m.draft.needsReview ? "要確認" : "自動集計") : m.result ? "記録済み" : ""}
						</option>
					))}
				</select>
			</div>
			<MonthlyTotals row={row} monthly={data.funds.monthly} />
			<details key={row.month} open={row.draft?.needsReview || undefined}>
				<summary className="cursor-pointer font-semibold text-primary text-sm">
					{row.result && row.draft ? "手動で補正" : "家族の手取りと消費支出を確認・入力"}
				</summary>
				<form
					onChange={() => change(true)}
					className="space-y-3 mt-3 text-sm"
					key={`${row.month}-${row.version}-${!!row.draft}`}
					onSubmit={(e) => {
						e.preventDefault();
						void save(row, new FormData(e.currentTarget));
					}}
				>
					{!row.draft && (
						<p>
							家族全員の合計を入力します。カードは銀行引落月に一度だけ含めます。CSVの金額は加算されません。
						</p>
					)}
					<p>
						投資・口座間の振替、借入・元本返済、資産売却代金は除き、利息の支払いは含めます。不明な額は空欄にしてください。
					</p>
					<div className="grid gap-3 sm:grid-cols-2">
						<label>
							手取り収入（円）
							<input
								className={field}
								name="income"
								inputMode="numeric"
								defaultValue={row.income ?? row.draft?.income ?? ""}
							/>
						</label>
						<label>
							消費支出（円）
							<input
								className={field}
								name="consumption"
								inputMode="numeric"
								defaultValue={row.consumption ?? row.draft?.consumption ?? ""}
							/>
						</label>
						<label>
							ローンの元本返済（円、返済なしは0）
							<input
								className={field}
								name="principal"
								inputMode="numeric"
								defaultValue={row.principal ?? row.draft?.principal ?? ""}
							/>
						</label>
					</div>
					{row.draft?.needsReview && (
						<label className="flex items-center gap-2">
							<input type="checkbox" required />
							未反映の取引を確認しました
						</label>
					)}
					{error && <p role="alert">{error}</p>}
					<Button disabled={busy} type="submit">
						{row.draft
							? row.draft.needsReview
								? "家計案を確定"
								: "補正して保存"
							: "家計収支を保存"}
					</Button>
				</form>
			</details>
		</section>
	);
}
