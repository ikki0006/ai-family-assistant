import { useState } from "react";

import {
	type Account,
	type AssetApi,
	type Entry,
	type Label,
	type Portfolio,
	type Profile,
	allocation,
	amount,
	clean,
	defaultPart,
	exchange,
	isDebt,
	reusable,
	target,
	unknown,
} from "../application/assets";
import { Button } from "./ui/button";
const field = "w-full min-h-11 rounded-xl border bg-background px-3 text-base";
const yen = (n: number) => `${n.toLocaleString("ja-JP")}円`;
function Classification({
	data,
	value,
	change,
	assetOnly = false,
}: { data: Portfolio; value: Label; change: (v: Label) => void; assetOnly?: boolean }) {
	function update(patch: Partial<Label>) {
		const next = { ...value, ...patch };
		if (isDebt(next)) {
			next.plan = "通常";
			next.liquid = "対象外";
		} else if (["企業型DC", "iDeCo", "米国401(k)"].includes(next.plan))
			next.liquid = "引き出し制限あり";
		else if (patch.category || patch.plan)
			next.liquid =
				next.plan === "NISA"
					? "売却・出金が必要"
					: ((
							{
								現金: "すぐ使える",
								預貯金: "すぐ使える",
								不動産: "換金に時間がかかる",
								株式: "売却・出金が必要",
								投資信託: "売却・出金が必要",
							} as Record<string, string>
						)[next.category] ?? "未確認");
		change(next);
	}
	const select = (key: keyof Label, title: string, items: string[]) => (
		<label>
			{title}
			<select
				className={field}
				value={value[key]}
				onChange={(e) => update({ [key]: e.target.value })}
			>
				{items.map((x) => (
					<option key={x}>{x}</option>
				))}
			</select>
		</label>
	);
	return (
		<div className="grid gap-2 sm:grid-cols-3">
			{select(
				"category",
				"種類",
				data.categories.filter((x) => !assetOnly || !isDebt({ ...value, category: x })),
			)}
			{!isDebt(value) && (
				<>
					{select("plan", "制度", data.plans)}
					{select(
						"liquid",
						"流動性",
						data.liquidity.filter(
							(x) =>
								x !== "対象外" &&
								(!["企業型DC", "iDeCo", "米国401(k)"].includes(value.plan) ||
									x === "引き出し制限あり"),
						),
					)}
				</>
			)}
		</div>
	);
}
export function AccountEditor({
	account,
	api,
	data,
	refresh,
}: { account?: Account; api: AssetApi; data: Portfolio; refresh: () => void }) {
	const [id] = useState(() => crypto.randomUUID());
	const [name, setName] = useState(account?.name ?? "");
	const [profile, set] = useState<Profile>(
		account?.profile ?? { ...unknown, holder: "", bank: "", included: true },
	);
	const [busy, wait] = useState(false);
	const [error, fail] = useState("");
	async function save() {
		wait(true);
		try {
			await api.change(
				account
					? { ...target(account), type: "profile", profile }
					: { type: "create", id, name, profile },
			);
			refresh();
		} catch (e) {
			fail(e instanceof Error ? e.message : "保存できませんでした。");
		} finally {
			wait(false);
		}
	}
	return (
		<details className="rounded-xl bg-muted p-4 text-sm">
			<summary className="cursor-pointer font-bold">
				{account ? (account.profile ? "口座設定" : "以前の記録を引き継ぐ") : "＋ 口座・資産を追加"}
			</summary>
			<div className="mt-3 grid gap-3">
				{!account && (
					<label>
						口座・資産名
						<input
							className={field}
							maxLength={80}
							placeholder="例　生活費、証券、企業型DC"
							value={name}
							onChange={(e) => setName(e.target.value)}
						/>
					</label>
				)}
				<div className="grid gap-2 sm:grid-cols-2">
					{(["holder", "bank"] as const).map((k) => (
						<label key={k}>
							{k === "holder" ? "名義（任意）" : "金融機関（任意）"}
							<input
								className={field}
								maxLength={80}
								value={profile[k]}
								onChange={(e) => set({ ...profile, [k]: e.target.value })}
							/>
						</label>
					))}
				</div>
				<Classification value={profile} data={data} change={(v) => set({ ...profile, ...v })} />
				<label>
					<input
						type="checkbox"
						checked={profile.included}
						onChange={(e) => set({ ...profile, included: e.target.checked })}
					/>{" "}
					集計に含める（ほかの口座に含まれる場合は外す）
				</label>
				<p>
					保存すると、家族がWeb・MCPで過去の履歴を閲覧し、残高を更新できます。口座番号は入力しないでください。
				</p>
				{error && <p role="alert">{error}</p>}
				<Button disabled={!name.trim() || busy} onClick={save}>
					{account && !account.profile ? "履歴を含めて家族に共有する" : "保存する"}
				</Button>
			</div>
		</details>
	);
}
type Line = { id: string; label: Label; raw: string };
export function BalanceEditor({
	account,
	data,
	stage,
}: { account: Account & { profile: Profile }; data: Portfolio; stage: (v: Entry | null) => void }) {
	const [raw, set] = useState("");
	const [rate, quote] = useState("");
	const [usd, foreign] = useState(false);
	const [rows, edit] = useState<Line[]>([]);
	const [at, time] = useState("");
	const [error, fail] = useState("");
	const last = account.history[0];
	const debt = isDebt(account.profile);
	if (account.profile.category === "未分類" && last && last.yen < 0)
		return (
			<p className="mt-3 text-sm">
				負債として集計しています。残高を更新するには「口座設定」で種類を選んでください。
			</p>
		);
	function values(date: string, same: boolean) {
		if (same && last) return { value: Math.abs(last.yen), fx: null };
		if (usd) {
			const fx = { usd: clean(raw), rate: clean(rate), at: date };
			return { value: exchange(fx.usd, fx.rate), fx };
		}
		if (raw) return { value: amount(raw), fx: null };
		if (!rows.length) throw Error("金額を入力してください。");
		return { value: rows.reduce((n, row) => n + amount(row.raw), 0), fx: null };
	}
	function preview(same = false) {
		try {
			const date = at ? new Date(`${at}+09:00`).toISOString() : new Date().toISOString();
			const { value, fx } = values(date, same);
			const parts =
				same && last?.details
					? last.details.parts
					: allocation(
							account.profile,
							rows.map((r) => ({ ...r.label, raw: r.raw })),
							value,
						);
			stage({
				...target(account),
				type: "record",
				at: date,
				key: crypto.randomUUID(),
				yen: debt ? -value : value,
				details: { parts, fx },
			});
			fail("");
		} catch (e) {
			fail(e instanceof Error ? e.message : "金額を確認してください。");
		}
	}
	return (
		<details className="mt-3" onInput={() => stage(null)}>
			<summary className="cursor-pointer font-semibold text-primary">残高を更新</summary>
			<div className="mt-3 grid gap-3 text-sm">
				<label>
					{debt ? "未返済額（正の金額）" : "残高・評価額"}（{usd ? "米ドル" : "円"}）
					<input
						className={field}
						inputMode={usd ? "decimal" : "numeric"}
						value={raw}
						onChange={(e) => set(e.target.value)}
					/>
				</label>
				<label>
					<input type="checkbox" checked={usd} onChange={(e) => foreign(e.target.checked)} />{" "}
					米ドルから換算
				</label>
				{usd && (
					<label>
						1米ドルあたりの円換算レート
						<input
							className={field}
							inputMode="decimal"
							value={rate}
							onChange={(e) => quote(e.target.value)}
						/>
					</label>
				)}
				<label>
					基準日時（日本時間・空欄なら現在）
					<input
						type="datetime-local"
						className={field}
						value={at}
						onChange={(e) => time(e.target.value)}
					/>
				</label>
				{last && (
					<Button
						variant="outline"
						onClick={() => {
							stage(null);
							time(new Date(Date.parse(last.at) + 32400000).toISOString().slice(0, 23));
						}}
					>
						直近の記録と同じ日時で訂正
					</Button>
				)}
				{rows.map((row) => {
					const change = (patch: Partial<Line>) => {
						stage(null);
						edit(rows.map((x) => (x === row ? { ...row, ...patch } : x)));
					};
					return (
						<fieldset key={row.id} className="grid gap-2 rounded-xl bg-muted p-3">
							<legend>内訳</legend>
							<Classification
								value={row.label}
								data={
									defaultPart(account.profile) === unknown
										? data
										: { ...data, plans: [account.profile.plan] }
								}
								change={(label) => change({ label })}
								assetOnly
							/>
							<label>
								金額（円）
								<input
									className={field}
									inputMode="numeric"
									value={row.raw}
									onChange={(e) => change({ raw: e.target.value })}
								/>
							</label>
							<Button
								variant="ghost"
								onClick={() => {
									stage(null);
									edit(rows.filter((r) => r !== row));
								}}
							>
								内訳を削除
							</Button>
						</fieldset>
					);
				})}
				{!debt && (
					<Button
						variant="outline"
						onClick={() => {
							stage(null);
							edit([
								...rows,
								{ id: crypto.randomUUID(), label: defaultPart(account.profile), raw: "" },
							]);
						}}
					>
						＋ 内訳を追加
					</Button>
				)}
				{error && <p role="alert">{error}</p>}
				{last &&
					!rows.length &&
					!raw &&
					!usd &&
					(reusable(account.profile, last) ? (
						<Button variant="outline" onClick={() => preview(true)}>
							前回と同額・同じ内訳で確認（{yen(last.yen)}）
						</Button>
					) : (
						<p>現在の分類や換算レートに合わせて、金額と内訳を確認してください。</p>
					))}
				<Button onClick={() => preview()}>確認一覧に追加</Button>
			</div>
		</details>
	);
}
export function Updates({
	api,
	data,
	refresh,
	history,
}: {
	api: AssetApi;
	data: Portfolio;
	refresh: () => void;
	history: (a: Account) => React.ReactNode;
}) {
	const [pending, set] = useState<Record<string, Entry>>({});
	const [busy, wait] = useState(false);
	const [notice, report] = useState("");
	function stage(id: string, value: Entry | null) {
		set((old) => {
			const next = { ...old };
			if (value) next[id] = value;
			else delete next[id];
			return next;
		});
	}
	async function save() {
		wait(true);
		const errors: string[] = [];
		for (const item of Object.values(pending)) {
			try {
				await api.change(item);
				stage(item.id, null);
			} catch (e) {
				errors.push(e instanceof Error ? e.message : "保存できませんでした。");
			}
		}
		wait(false);
		report(
			errors.length
				? `未保存 ${errors.length}件。確認一覧に残しました。${errors[0]}`
				: "保存しました。",
		);
		refresh();
	}
	return (
		<div className="space-y-4">
			<AccountEditor key={data.accounts.length} api={api} data={data} refresh={refresh} />
			{data.accounts.map((a) => (
				<div key={a.id} className="rounded-2xl border bg-card p-5">
					<p className="text-sm text-muted-foreground">
						{[
							a.profile?.bank,
							a.profile?.holder,
							a.profile?.category,
							a.profile?.included === false ? "集計対象外" : "",
						]
							.filter(Boolean)
							.join(" ・ ")}
					</p>
					{history(a)}
					<div className="mt-3">
						<AccountEditor key={a.version} api={api} data={data} account={a} refresh={refresh} />
					</div>
					{a.profile && (
						<BalanceEditor
							key={`${a.version}-${a.head}`}
							account={{ ...a, profile: a.profile }}
							data={data}
							stage={(v) => stage(a.id, v)}
						/>
					)}
				</div>
			))}
			{notice && <output>{notice}</output>}
			{Object.keys(pending).length > 0 && (
				<section className="space-y-3 rounded-2xl bg-secondary p-5">
					<h2 className="font-bold">家族に共有する更新内容</h2>
					{Object.values(pending).map((item) => {
						const a = data.accounts.find((a) => a.id === item.id);
						const last = a?.history[0];
						return (
							<div key={item.key} className="border-b pb-2 text-sm">
								<strong>
									{a?.name}　{yen(item.yen)}
								</strong>{" "}
								{last && `（前回差 ${yen(item.yen - last.yen)}）`}
								<p>{new Date(item.at).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" })}</p>
								{item.details.parts
									.map((p) => `${p.category}・${p.plan}・${p.liquid} ${yen(p.yen)}`)
									.join(" / ")}
								<Button variant="ghost" onClick={() => stage(item.id, null)}>
									今回はスキップ
								</Button>
							</div>
						);
					})}
					<Button disabled={busy} onClick={save}>
						まとめて保存（{Object.keys(pending).length}件）
					</Button>
				</section>
			)}
		</div>
	);
}
