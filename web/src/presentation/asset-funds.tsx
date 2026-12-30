import { useState } from "react";
import {
	type AssetApi,
	type Portfolio,
	amount,
	target,
	unchangedAllocation,
} from "../application/assets";
import { monthLabel, yen } from "./asset-charts";
import { Button } from "./ui/button";
type Goal = Portfolio["funds"]["goals"][number];
type Props = { data: Portfolio; api: AssetApi; refresh: () => void };
const field = "mt-1 min-h-11 w-full min-w-0 rounded-xl border bg-background px-3 text-base";
function FundStatus({ goal: g }: { goal: Goal }) {
	const s = g.status;
	if (!s)
		return (
			<p className="text-sm text-warm-ink bg-warm rounded-lg p-2">
				「配分・確認」で今月の配分と残高を確認してください
			</p>
		);
	const gap = s.held - s.planned;
	return (
		<>
			<progress
				className="goal-progress h-2 w-full"
				aria-label={g.name}
				value={s.held}
				max={g.yen}
			/>
			<div className="flex flex-wrap justify-between gap-1 text-sm">
				<span>
					確保 {yen(String(s.held))} / {yen(String(g.yen))}
				</span>
				<strong>
					{s.missing === 0
						? "準備完了"
						: s.monthly === null
							? `期限到来・あと${yen(String(s.missing))}`
							: `月${yen(String(s.monthly))}`}
				</strong>
			</div>
			<p className="text-sm text-muted-foreground">
				今月の予定 {yen(String(s.planned))} ・{" "}
				{gap === 0
					? "計画どおり"
					: `計画より${yen(String(Math.abs(gap)))}${gap > 0 ? "先行" : "遅れ"}`}
			</p>
		</>
	);
}
function balanceDate(r: Portfolio["accounts"][number]["history"][number]) {
	const date = new Date(r.sync?.updated ?? r.at).toLocaleDateString("ja-JP", {
		timeZone: "Asia/Tokyo",
	});
	return r.sync && !r.sync.updated ? `取得日 ${date}・銀行の更新日不明` : `${date}時点`;
}
function Shares({
	data,
	goal,
	batch,
	prefix = "",
}: { batch: boolean; prefix?: string; data: Portfolio; goal?: Goal | undefined }) {
	return (
		<fieldset className="space-y-3">
			<legend className="font-bold">{prefix && goal?.name} 口座から確保する額（円）</legend>
			<p className="text-muted-foreground">
				すぐ引き出せる円預金を使います。実際の送金は行いません。取り崩したら残高と配分を更新してください。
			</p>
			{data.funds.deposits.map((d) => {
				const a = data.accounts.find((x) => x.id === d.id);
				const row = a?.history[0];
				const current = goal?.shares.find((s) => s.id === d.id)?.yen ?? 0;
				const limit = current + Math.max(0, d.free ?? 0);
				return (
					<label key={d.id} className="block break-all">
						{a?.name} {a?.profile.bank} {a?.profile.holder}
						<span className="block text-xs text-muted-foreground">
							{row && balanceDate(row)}{" "}
							{d.free === null
								? "要確認・残高を更新するか配分を解除"
								: d.free < 0
									? `配分超過 ${yen(String(-d.free))}`
									: `未配分 ${yen(String(d.free))}`}
						</span>
						<input
							className={field}
							type="number"
							min="0"
							max={batch ? undefined : limit}
							step="1"
							name={prefix + d.id}
							inputMode="numeric"
							defaultValue={current}
						/>
					</label>
				);
			})}
		</fieldset>
	);
}
function readShares(data: Portfolio, form: FormData, prefix = "") {
	return data.funds.deposits
		.map(({ id }) => ({ id, yen: amount(String(form.get(prefix + id) || 0)) }))
		.filter((s) => s.yen > 0);
}
function command(
	data: Portfolio,
	goal: Goal | undefined,
	form: FormData,
	close: boolean,
	batch: boolean,
) {
	const shares = close ? [] : readShares(data, form);
	const others = batch
		? data.funds.goals
				.filter((g) => g.id !== goal?.id)
				.map((g) => ({ id: g.id, shares: readShares(data, form, g.id) }))
		: [];
	const ids = new Set(
		[
			...shares,
			...(goal?.shares ?? []),
			...others.flatMap((g) => g.shares),
			...(batch ? data.funds.goals.flatMap((g) => g.shares) : []),
		].map((s) => s.id),
	);
	const cost = amount(String(form.get("yen")));
	if (shares.reduce((n, s) => n + s.yen, 0) > cost)
		throw Error("確保する額の合計が目標を超えています。");
	return {
		type: "fund" as const,
		version: data.funds.version,
		asOf: data.funds.month,
		targets: data.accounts.filter((a) => ids.has(a.id)).map(target),
		others,
		close,
		goal: {
			id: goal?.id ?? crypto.randomUUID(),
			name: String(form.get("name")),
			month: String(form.get("month")),
			yen: cost,
			shares,
		},
	};
}
function Editor({
	data,
	api,
	refresh,
	goal,
	done,
}: Props & { goal?: Goal | undefined; done: () => void }) {
	const [batch, toggle] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, warn] = useState("");
	async function save(form: FormData, close: boolean) {
		if (
			close &&
			!window.confirm("この目的の配分を解除して完了します。選択した配分の変更を確定しますか？")
		)
			return;
		setBusy(true);
		try {
			await api.change(command(data, goal, form, close, batch));
			done();
			refresh();
		} catch (e) {
			warn(e instanceof Error ? e.message : "保存できませんでした。");
			setBusy(false);
		}
	}
	return (
		<form
			className="space-y-3 rounded-xl bg-muted p-4 text-sm"
			onSubmit={(e) => {
				e.preventDefault();
				void save(
					new FormData(e.currentTarget),
					(e.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "close",
				);
			}}
		>
			<label className="block">
				目的
				<input
					required
					maxLength={80}
					className={field}
					name="name"
					defaultValue={goal?.name}
					placeholder="例　入学資金"
				/>
			</label>
			<div className="grid gap-3 sm:grid-cols-2">
				<label>
					目標額（円）
					<input
						required
						inputMode="numeric"
						name="yen"
						className={field}
						defaultValue={goal?.yen}
					/>
				</label>
				<label>
					積み立て完了月
					<input required className={field} type="month" name="month" defaultValue={goal?.month} />
				</label>
			</div>
			<Shares data={data} goal={goal} batch={batch} />
			{data.funds.goals.some((g) => g.id !== goal?.id) && (
				<label className="block">
					<input type="checkbox" checked={batch} onChange={(e) => toggle(e.target.checked)} />{" "}
					他の目的の配分もまとめて確定する
				</label>
			)}
			{batch &&
				data.funds.goals
					.filter((g) => g.id !== goal?.id)
					.map((g) => <Shares key={g.id} data={data} goal={g} batch prefix={g.id} />)}
			{goal && <p>目標額や期限を変えると、今月から計画を立て直します。</p>}
			{error && <p role="alert">{error}</p>}
			<div className="flex flex-wrap gap-2">
				<Button disabled={busy} type="submit">
					今月分を確定
				</Button>
				<Button variant="outline" disabled={busy} onClick={done}>
					閉じる
				</Button>
				{goal && (
					<Button type="submit" value="close" variant="ghost" disabled={busy}>
						配分を解除して完了
					</Button>
				)}
			</div>
		</form>
	);
}
function ConfirmExisting({ data, api, refresh }: Props) {
	const [busy, wait] = useState(false);
	const [error, warn] = useState("");
	const action = unchangedAllocation(data);
	// Larger edits can still be confirmed individually within the asset endpoint’s body limit.
	if (!action || new TextEncoder().encode(JSON.stringify(action)).length > 32768) return null;
	async function confirm() {
		if (!action) return;
		wait(true);
		try {
			await api.change(action);
			refresh();
		} catch (e) {
			warn(e instanceof Error ? e.message : "確定できませんでした。");
		} finally {
			wait(false);
		}
	}
	return (
		<details className="rounded-xl bg-muted p-3 text-sm">
			<summary className="cursor-pointer font-semibold">変更のない配分をまとめて確認</summary>
			<p className="mt-3">
				次の目的すべてを同じ配分で確定します。変更がある場合は各目的の「配分・確認」を使ってください。
			</p>
			{data.funds.goals
				.filter((g) => g.confirmed !== data.funds.month)
				.map((g) => (
					<div className="my-2 break-all" key={g.id}>
						<strong>{g.name}</strong>
						{!g.shares.length && <p>確保額 0円</p>}
						{g.shares.map((s) => {
							const a = data.accounts.find((a) => a.id === s.id);
							const row = a?.history[0];
							return (
								<p key={s.id}>
									{a?.name} {a?.profile.holder}　{yen(String(s.yen))}（{row && balanceDate(row)}）
								</p>
							);
						})}
					</div>
				))}
			{error && <p role="alert">{error}</p>}
			<Button disabled={busy} onClick={() => void confirm()}>
				配分を変えずに今月分を確定
			</Button>
		</details>
	);
}
export function Funds(props: Props) {
	const [draft, setDraft] = useState<{ id: string; data: Portfolio }>();
	const id = draft?.id;
	const data = draft?.data ?? props.data;
	function edit(id: string) {
		setDraft(id ? { id, data } : undefined);
	}
	const f = data.funds;
	if (!f) return null;
	return (
		<section className="space-y-3 rounded-2xl border bg-card p-4">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h2 className="font-bold">目的別の積み立て</h2>
				<Button disabled={!!id} variant="outline" onClick={() => edit("new")}>
					目的を追加
				</Button>
			</div>
			{f.goals.length > 0 ? (
				<p className="rounded-xl bg-secondary p-3 text-sm">
					来月以降の積立目安　
					<strong>{f.monthly === null ? "確認待ち" : `${yen(f.monthly)} / 月`}</strong>
					（期限到来分を除く）
				</p>
			) : (
				<p className="text-sm">教育費や修繕費を、今ある預金から目的別に確保できます。</p>
			)}
			{!draft && f.monthly === null && (
				<ConfirmExisting
					key={JSON.stringify([f.month, f.version, data.accounts.map(target)])}
					{...props}
				/>
			)}
			{draft && (f.version !== props.data.funds.version || f.month !== props.data.funds.month) && (
				<p role="alert">
					編集中に積み立ての情報が変わりました。入力を控え、閉じてから開き直してください。
				</p>
			)}
			{id === "new" && <Editor {...props} data={data} done={() => edit("")} />}
			{f.goals.map((g) => (
				<div key={g.id} className="space-y-2 border-t pt-3">
					<div className="flex flex-wrap items-center justify-between gap-1">
						<div>
							<h3 className="font-bold break-all">{g.name}</h3>
							<p className="text-sm text-muted-foreground">{monthLabel(g.month)}まで</p>
						</div>
						<Button disabled={!!id} variant="ghost" onClick={() => edit(g.id)}>
							配分・確認
						</Button>
					</div>
					<FundStatus goal={g} />
					{id === g.id && <Editor {...props} data={data} goal={g} done={() => edit("")} />}
				</div>
			))}
		</section>
	);
}
