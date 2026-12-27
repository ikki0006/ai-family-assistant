import { Check, Copy, RefreshCw, Users } from "lucide-react";
import { useState } from "react";
import type { Action, Settings } from "../application/calendar";
import { Button } from "./ui/button";

type Run = (action: Action, message?: string) => Promise<boolean>;
type Profile = Settings["profiles"][number];

function CodeEntry({ code, run }: { code: Settings["linkCode"]; run: Run }) {
	const [name, setName] = useState("");
	const [copied, setCopied] = useState("");
	const command = `連携 ${code?.code ?? ""}`;
	async function copy() {
		try {
			await navigator.clipboard.writeText(command);
			setCopied("コピーしました");
		} catch {
			setCopied("メッセージを選択してコピーしてください。");
		}
	}
	if (code)
		return (
			<div className="space-y-3 rounded-xl bg-secondary p-4">
				<p>家族LINEに次のメッセージを送ってください。メンションは不要です。</p>
				<div className="flex flex-wrap items-center gap-3">
					<strong className="select-all text-xl tabular-nums tracking-wider">{command}</strong>
					<Button variant="outline" onClick={copy}>
						<Copy size={16} />
						コピー
					</Button>
				</div>
				{copied && <output className="text-sm">{copied}</output>}
				<p className="text-sm">
					新規登録時の呼び名は「{code.name}」です。送信後、この画面で自分の名前を確認してください。
				</p>
				<p className="text-sm">
					有効期限は
					{new Date(code.expires).toLocaleTimeString("ja-JP", {
						timeZone: "Asia/Tokyo",
						hour: "2-digit",
						minute: "2-digit",
					})}
					（日本時間）です。
				</p>
				<Button variant="ghost" onClick={() => run({ type: "issueCode", name: code.name })}>
					コードを再発行
				</Button>
			</div>
		);
	return (
		<details className="rounded-xl bg-muted px-4">
			<summary className="cursor-pointer py-3 font-semibold text-sm">
				名前がない・同じ名前の人がいる場合
			</summary>
			<div className="space-y-3 pb-4">
				<p className="text-sm">
					呼び名を入力して、家族LINEから連携コードを送ってください。登録済みの名前は変わりません。
				</p>
				<label className="block text-sm font-semibold">
					自分の呼び名
					<input
						className="mt-1 block min-h-11 w-full rounded-xl border bg-card px-3 text-base"
						maxLength={20}
						value={name}
						onChange={(e) => setName(e.target.value)}
					/>
				</label>
				<Button
					disabled={!name.trim()}
					onClick={() => run({ type: "issueCode", name: name.trim() })}
				>
					連携コードを発行
				</Button>
			</div>
		</details>
	);
}

function profileLabel(profile: Profile) {
	if (profile.status === "self") return "自分";
	if (profile.status === "linked") return "連携済み";
	return profile.names.length ? "登録済み" : "確認待ち";
}

function Person({
	profile: p,
	canSelect,
	run,
}: { profile: Profile; canSelect: boolean; run: Run }) {
	const confirmed = p.names.length > 0;
	const [first, ...aliases] = confirmed ? p.names : p.pending;
	const selectable = canSelect && p.status === "available" && first;
	const label = profileLabel(p);
	const message = confirmed
		? `「${first}」を自分のプロフィールとして連携しますか？`
		: `「${p.pending.join("・")}」を家族LINEで使う呼び名として確定し、自分のプロフィールに登録しますか？`;
	return (
		<li className="flex flex-wrap items-center justify-between gap-3 py-4">
			<div className="min-w-0 space-y-1 break-words">
				<div className="flex flex-wrap items-center gap-2">
					<strong className="break-all">{first ?? "名前なし"}</strong>
					<span className="rounded-full bg-secondary px-2 py-1 text-xs font-medium">{label}</span>
					{p.matched && (
						<span className="flex items-center gap-1 text-sm text-primary">
							<Check size={16} />
							コード一致
						</span>
					)}
				</div>
				{aliases.length > 0 && (
					<p className="text-sm text-muted-foreground">{aliases.join("・")}</p>
				)}
				{confirmed && p.pending.length > 0 && (
					<p className="text-sm">確認待ちの呼び名　{p.pending.join("・")}</p>
				)}
			</div>
			{selectable &&
				(p.ambiguous && !p.matched ? (
					<span className="text-sm">同名のためコードで確認</span>
				) : (
					<Button onClick={() => run({ type: "link", ref: p.ref }, message)}>
						{confirmed ? "自分として登録" : "呼び名を確定して登録"}
					</Button>
				))}
		</li>
	);
}

export function FamilyProfiles({
	data,
	run,
	refresh,
}: { data: Settings; run: Run; refresh: () => void }) {
	return (
		<section className="space-y-3 rounded-2xl border bg-card p-5 shadow-sm">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h2 className="flex items-center gap-2 text-lg font-bold">
					<Users size={19} />
					家族のプロフィール
				</h2>
				<Button variant="ghost" onClick={refresh}>
					<RefreshCw size={15} />
					更新
				</Button>
			</div>
			<p className="text-sm text-muted-foreground">
				くろひつじが家族LINEで覚えている呼び名です。
				{!data.name && "自分の名前を選ぶと、Googleカレンダーを接続できます。"}
			</p>
			{data.profiles.length ? (
				<ul className="divide-y border-t">
					{data.profiles.map((p) => (
						<Person key={p.ref} profile={p} canSelect={!data.name} run={run} />
					))}
				</ul>
			) : (
				<p className="py-3 text-sm">まだプロフィールがありません。</p>
			)}
			{!data.name && <CodeEntry key={data.linkCode?.code} code={data.linkCode} run={run} />}
		</section>
	);
}
