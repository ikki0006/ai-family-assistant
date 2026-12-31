import { useEffect, useState } from "react";
import { type Preview, preview } from "../../../shared/card";
import type { AssetApi, SpendingView } from "../application/assets";
import { yen } from "./asset-charts";
import { Button } from "./ui/button";
const field = "block min-h-11 w-full rounded-xl border bg-background px-3 text-base";
function money(n: number) {
	return yen(String(n));
}
function Breakdown({ view: v }: { view: SpendingView }) {
	const s = v.suggestion;
	const [unknownOnly, filter] = useState(false);
	const unknown = v.shops.filter((r) => r.purpose === "用途不明");
	const shops = unknownOnly && unknown.length ? unknown : v.shops;
	return (
		<div className="space-y-2">
			<p className="text-xl font-bold">
				{money(v.total)}{" "}
				<span className="text-sm font-normal">
					{v.current.source}・{v.current.complete ? "確認済み" : "取込分のみ"}
				</span>
			</p>
			<p>
				{v.previous === null
					? "同じカードで2か月分を確認すると比較できます。"
					: `前月差 ${v.total > v.previous ? "+" : ""}${money(v.total - v.previous)}`}
			</p>
			{v.average !== null && (
				<p>
					直前3か月平均 {money(v.average)} ・ 差額 {money(v.total - v.average)}
				</p>
			)}
			<p className="text-sm text-muted-foreground">
				利用月ごとの分析です。銀行引落月の収支には加算しません。
			</p>
			{!!v.purposes?.length && (
				<div className="space-y-1 text-sm">
					<h3 className="font-bold">
						{v.shops.some((r) => r.familyPurpose)
							? "使い道（家族の設定と店名からの推定）"
							: "使い道（店名から推定）"}
					</h3>
					{v.purposes.map((p) => (
						<p key={p.name} className="flex justify-between gap-2 tabular-nums">
							<span>{p.name}</span>
							<span>
								{money(p.yen)}
								{p.average !== null && `（直前3か月平均 ${money(p.average)}）`}
							</span>
						</p>
					))}
				</div>
			)}
			{s && s.average !== null && s.frequency !== null && (
				<p className="rounded-xl bg-highlight p-3 text-highlight-ink break-all">
					{s.reason}　{s.shop}
					<br />
					直前3か月平均 {s.frequency.toFixed(1)}回・{money(s.average)} → 選択月 {s.count}回・
					{money(s.yen)}。1回あたり約
					{money(Math.round(s.yen / s.count))}です。
				</p>
			)}
			<details>
				<summary className="cursor-pointer text-primary">利用先ごとの内訳</summary>
				{unknown.length > 0 && (
					<div className="my-2 rounded-xl bg-secondary px-3 py-2">
						<label className="flex min-h-11 items-center gap-2 font-bold">
							<input
								type="checkbox"
								className="size-5"
								checked={unknownOnly}
								onChange={(e) => filter(e.target.checked)}
							/>
							用途不明だけ表示（{unknown.length}店）
						</label>
						<p>
							店名から使い道を判断できなかった分も合計に含まれます。家族LINEで利用先と費目を伝えて設定したら「明細を再読み込み」で反映できます。
						</p>
					</div>
				)}
				{shops.map((r) => (
					<div key={r.shop} className="border-t py-2 break-all">
						<strong>{r.shop}</strong>
						{r.purpose && (
							<span className="ml-2 inline-block rounded-lg bg-secondary px-2 py-1 text-xs font-bold">
								{r.purpose}
								{r.familyPurpose ? "（家族設定）" : r.purpose === "用途不明" ? "" : "（推定）"}
							</span>
						)}{" "}
						{r.recurring && "・4か月同額"}
						<br />
						{money(r.yen)} ・ {r.count}回{" "}
						{r.refund
							? "（返金あり）"
							: r.count > 0
								? `・平均 ${money(Math.round(r.yen / r.count))}`
								: ""}
						{r.previous !== null && (
							<p>
								前月 {money(r.previous)} {r.average !== null && `・3か月平均 ${money(r.average)}`}
							</p>
						)}
					</div>
				))}
			</details>
		</div>
	);
}
function Entries({ rows, set }: { rows: Preview[]; set: (v: Preview[]) => void }) {
	return (
		<div className="max-h-72 overflow-y-auto">
			{rows.map((r) => (
				<label className="flex items-center gap-2 border-t py-2" key={r.key}>
					<input
						className="size-5 shrink-0"
						type="checkbox"
						checked={r.include}
						onChange={() =>
							set(rows.map((x) => (x.key === r.key ? { ...x, include: !x.include } : x)))
						}
					/>
					<span className="min-w-0 flex-1 break-all">
						{r.day.slice(5)} {r.shop} {r.duplicate && <b>重複候補</b>}
					</span>
					<span>{money(r.yen)}</span>
				</label>
			))}
		</div>
	);
}
function Importer({
	api,
	view,
	refresh,
	today,
}: { api: AssetApi; view: SpendingView; refresh: () => void; today: string }) {
	const c = view.current;
	const [source, name] = useState(c.source);
	const [rows, set] = useState<Preview[]>(() =>
		c.entries.map((r) => ({ ...r, include: true, duplicate: false })),
	);
	const [complete, mark] = useState(c.complete);
	const [busy, wait] = useState(false);
	const [info, note] = useState("");
	const [error, warn] = useState("");
	const checked = rows.filter((r) => r.include);
	async function run(job: () => Promise<void>) {
		wait(true);
		warn("");
		try {
			await job();
		} catch (e) {
			warn(e instanceof Error ? e.message : "確認できませんでした。");
		} finally {
			wait(false);
		}
	}
	async function add(file: File) {
		const result = await api.cardCsv(file, c.month);
		const next = preview(rows, result.rows);
		if (result.paypay && !source.trim() && !rows.length) name("PayPayカード");
		note(
			`対象月外 ${result.skipped}件・同一IDまたは再取込 ${rows.length + result.rows.length - next.length}件を除外`,
		);
		set(next);
		mark(false);
	}
	const marked = new Set(c.entries.filter((r) => r.necessary).map((r) => r.shop));
	const [necessary, update] = useState(() => new Set(marked));
	if (view.suggestion) marked.add(view.suggestion.shop);
	async function save() {
		if (
			!window.confirm(
				`${c.month} の${source}の明細を選択した${checked.length}件で保存します。未選択の明細は除外されます。`,
			)
		)
			return;
		await api.saveSpending({
			...c,
			...(!c.version ? { cardId: "new" } : {}),
			source,
			complete,
			entries: checked.map(({ key, shop, day, yen }) => ({
				key,
				shop,
				day,
				yen,
				...(necessary.has(shop) ? { necessary: true } : {}),
			})),
		});
		refresh();
	}
	return (
		<details className="border-t pt-3" open={!c.version}>
			<summary className="cursor-pointer font-semibold text-primary">明細を確認・CSVを追加</summary>
			<fieldset disabled={busy} className="mt-2 min-w-0 space-y-3">
				<p>
					同じカード1枚の利用日・利用店名・利用金額を含むCSVを選択してください。月をまたぐ場合は利用月ごとに取り込みます。ファイルは端末内で読みます。
				</p>
				<label className="block">
					カードの呼び名（番号不要）
					<input
						className={field}
						maxLength={80}
						readOnly={c.version > 0}
						value={source}
						onChange={(e) => {
							name(e.target.value);
							mark(false);
						}}
					/>
				</label>
				<input
					aria-label="利用明細CSV"
					className="w-full"
					accept=".csv,text/csv"
					type="file"
					onChange={(e) => {
						const file = e.target.files?.[0];
						e.target.value = "";
						if (file) void run(() => add(file));
					}}
				/>
				{info && <output>{info}</output>}
				<p>
					期間の重なりを確認してください。同日同額の重複候補は初期選択から外しています。別の利用ならチェックしてください。振替やカード引落は除外してください。
				</p>
				<Entries
					rows={rows}
					set={(v) => {
						set(v);
						mark(false);
					}}
				/>
				<p className="font-bold">
					保存対象 {checked.length}件　{money(checked.reduce((n, r) => n + r.yen, 0))}
				</p>
				<label className="flex items-center gap-2">
					<input
						className="size-5 shrink-0"
						type="checkbox"
						checked={complete}
						disabled={c.month >= today}
						onChange={(e) => mark(e.target.checked)}
					/>
					月末までの利用がすべてそろった（終了した月のみ）
				</label>
				{!checked.length && (
					<p>0件で保存すると、確認済みなら利用0円、未確認なら集計対象外になります。</p>
				)}
				{error && <p role="alert">{error}</p>}
				{[...marked].map((shop) => (
					<label key={shop} className="flex items-center gap-2 break-all">
						<input
							type="checkbox"
							className="size-5 shrink-0"
							checked={necessary.has(shop)}
							onChange={(e) => {
								const next = new Set(necessary);
								if (e.target.checked) next.add(shop);
								else next.delete(shop);
								update(next);
							}}
						/>
						{shop}は必要な支出（この月から4か月間、提案を休む）
					</label>
				))}
				<Button disabled={!source.trim()} onClick={() => void run(save)}>
					選択した明細を保存
				</Button>
			</fieldset>
		</details>
	);
}
function Monthly({
	leave,
	api,
	month,
	today,
	changed,
	refresh,
}: {
	leave: () => boolean;
	refresh: () => void;
	changed: (d: boolean) => void;
	api: AssetApi;
	month: string;
	today: string;
}) {
	const [view, set] = useState<SpendingView | null>();
	const [selected, select] = useState("all");
	const [cards, options] = useState<SpendingView["cards"]>([]);
	const [revision, reload] = useState(0);
	useEffect(() => {
		let active = true;
		if (selected === "new") return;
		if (revision > 0) set(undefined);
		void api.spending(month, selected).then(
			(v) => {
				if (!active) return;
				if (selected === "all") options(v.cards ?? []);
				set(v);
			},
			() => {
				if (active) set(null);
			},
		);
		return () => {
			active = false;
		};
	}, [api, month, revision, selected]);
	if (!view)
		return view === null ? (
			<p role="alert">明細を取得できませんでした。</p>
		) : (
			<output>読み込み中…</output>
		);
	return (
		<>
			{cards.length > 0 && (
				<label className="block">
					対象カード
					<select
						className={field}
						value={selected}
						onChange={(e) => {
							if (!leave()) return;
							const id = e.target.value;
							if (id === "new")
								set({
									...view,
									current: { month, entries: [], source: "", complete: false, version: 0 },
									suggestion: null,
								});
							else set(undefined);
							select(id);
						}}
					>
						<option value="all">{cards.length > 1 ? "家族合計" : cards[0]?.source}</option>
						{cards.length > 1 &&
							cards.map((c) => (
								<option key={c.cardId} value={c.cardId}>
									{c.source}（
									{c.complete ? "確認済み" : c.active === false ? "対象外" : "取込分のみ"}）
								</option>
							))}
						<option value="new">別のカードを追加</option>
					</select>
				</label>
			)}
			{selected !== "new" &&
				(view.cards?.some((c) => c.active !== false) ?? view.current.version > 0) && (
					<Breakdown view={view} />
				)}
			{selected === "all" && cards.length > 1 ? (
				<p>明細の確認・変更は対象カードを選んでください。</p>
			) : (
				<div onChangeCapture={() => changed(true)}>
					<Importer
						key={selected + view.current.version}
						api={api}
						view={view}
						today={today}
						refresh={() => {
							changed(false);
							refresh();
							set(undefined);
							select("all");
							reload((n) => n + 1);
						}}
					/>
				</div>
			)}
		</>
	);
}
export function Spending({
	api,
	today,
	refresh,
}: { refresh: () => void; api: AssetApi; today: string }) {
	const [dirty, dirtyState] = useState(false);
	const [serial, bump] = useState(0);
	function leave() {
		if (dirty && !window.confirm("未保存の明細を破棄しますか？")) return false;
		dirtyState(false);
		return true;
	}
	const [open, toggle] = useState(false);
	const [month, select] = useState(() => {
		const d = new Date(`${today}-01T00:00:00Z`);
		d.setUTCMonth(d.getUTCMonth() - 1);
		return d.toISOString().slice(0, 7);
	});
	return (
		<section className="min-w-0 rounded-2xl border bg-card p-4 text-sm">
			<button
				className="flex min-h-11 w-full justify-between items-center text-base font-bold"
				aria-expanded={open}
				type="button"
				onClick={() => {
					if (leave()) toggle(!open);
				}}
			>
				カード利用分析（任意）
				<span className="text-sm text-primary">{open ? "閉じる" : "明細・CSV"}</span>
			</button>
			{open && (
				<div className="space-y-3">
					<label className="block">
						利用月
						<input
							className={field}
							type="month"
							max={today}
							value={month}
							onChange={(e) => {
								if (leave()) select(e.target.value);
							}}
						/>
					</label>
					<Button
						variant="outline"
						onClick={() => {
							if (leave()) bump((n) => n + 1);
						}}
					>
						明細を再読み込み
					</Button>
					{month && month <= today && (
						<Monthly
							leave={leave}
							changed={dirtyState}
							refresh={refresh}
							key={month + serial}
							api={api}
							month={month}
							today={today}
						/>
					)}
				</div>
			)}
		</section>
	);
}
