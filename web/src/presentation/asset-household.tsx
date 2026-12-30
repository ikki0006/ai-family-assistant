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
function Totals({ row, monthly }: { row: Row; monthly: string | null }) {
	if (!row.result)
		return (
			<p className="text-sm text-muted-foreground">手取りと消費支出がそろうと収支を表示します。</p>
		);
	const { savings, rate } = row.result;
	return (
		<div className="space-y-1 rounded-xl bg-secondary p-3">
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
				!window.confirm("この月の家計収支を上書きしますか？ 空欄にした金額は削除されます。")
			)
				return;
			await api.change({
				type: "household",
				month: r.month,
				version: r.version,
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
							{monthLabel(m.month)} {m.result ? "記録済み" : ""}
						</option>
					))}
				</select>
			</div>
			<Totals row={row} monthly={data.funds.monthly} />
			<details>
				<summary className="cursor-pointer font-semibold text-primary text-sm">
					家族の手取りと消費支出を確認・入力
				</summary>
				<form
					onChange={() => change(true)}
					className="space-y-3 mt-3 text-sm"
					key={`${row.month}-${row.version}`}
					onSubmit={(e) => {
						e.preventDefault();
						void save(row, new FormData(e.currentTarget));
					}}
				>
					<p>
						家族全員の合計を入力します。カード利用分は利用月の支出に一度だけ含めます。CSVの金額は自動で加算されません。
					</p>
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
								defaultValue={row.income ?? ""}
							/>
						</label>
						<label>
							消費支出（円）
							<input
								className={field}
								name="consumption"
								inputMode="numeric"
								defaultValue={row.consumption ?? ""}
							/>
						</label>
						<label>
							ローンの元本返済（円、返済なしは0）
							<input
								className={field}
								name="principal"
								inputMode="numeric"
								defaultValue={row.principal ?? ""}
							/>
						</label>
					</div>
					{error && <p role="alert">{error}</p>}
					<Button disabled={busy} type="submit">
						家計収支を保存
					</Button>
				</form>
			</details>
		</section>
	);
}
