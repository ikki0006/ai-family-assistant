import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarDays, Link2, LockKeyhole } from "lucide-react";
import { useState } from "react";
import type { Action, CalendarApi, Entry, Item, Settings, Sharing } from "../application/calendar";
import { Header } from "./portal";
import { Button } from "./ui/button";

const labels = {
	off: "使わない",
	private: "自分のWebだけ",
	busy: "時間帯だけ共有",
	details: "予定名と時間を共有",
};
const card = "rounded-2xl border bg-card p-5 space-y-4";
const field = "min-h-11 min-w-0 max-w-full rounded-xl bg-background border px-3 text-base";
type Run = (action: Action, message?: string) => Promise<boolean>;
function Connections({ data, run }: { data: Settings; run: Run }) {
	return (
		<section className={card}>
			<h2 className="flex items-center gap-2 text-lg font-bold">
				<Link2 size={19} />
				アカウント連携
			</h2>
			{!data.name ? (
				<>
					<p>
						家族LINEでくろひつじをメンションして「プロフィール登録:
						呼び名」と送り、同じLINEアカウントで本人確認してください。
					</p>
					<Button
						disabled={!data.providers.line}
						onClick={() => run({ type: "begin", provider: "line" })}
					>
						LINEで本人確認
					</Button>
					{!data.providers.line && <p>LINE Login の設定が必要です。</p>}
				</>
			) : (
				<>
					<div className="flex flex-wrap items-center justify-between gap-2">
						<span>
							LINE 連携済み　<strong>{data.name}</strong>
						</span>
						<Button
							variant="ghost"
							onClick={() =>
								run(
									{ type: "unlink" },
									"すべてのカレンダー連携とLINEの本人確認を解除しますか？ Googleの予定は残ります。",
								)
							}
						>
							連携を解除
						</Button>
					</div>
					<p className="text-sm">
						自分が所有するカレンダーを選べます。同じアカウントを再連携すると共有設定はすべて「使わない」に戻ります。
					</p>
					{data.providers.google ? (
						<div className="flex flex-wrap gap-2">
							<Button onClick={() => run({ type: "begin", provider: "google" })}>
								Googleと連携
							</Button>
							<Button
								variant="outline"
								onClick={() =>
									run(
										{ type: "begin", provider: "edit" },
										"Webから予定を登録・変更できる権限を追加しますか？",
									)
								}
							>
								編集権限つきで連携
							</Button>
						</div>
					) : (
						<p>Google OAuth の設定が必要です。</p>
					)}
				</>
			)}
		</section>
	);
}

function Editor({
	entry,
	id,
	run,
	onClose,
}: { entry: Entry; id: string; run: Run; onClose: () => void }) {
	const [title, setTitle] = useState(entry.title);
	const [start, setStart] = useState(entry.start.replace(" ", "T"));
	const [end, setEnd] = useState(entry.endExclusive.replace(" ", "T"));
	return (
		<div className="grid gap-3 rounded-xl bg-muted p-4">
			<label className="grid gap-1">
				予定名
				<input
					className={field}
					maxLength={100}
					value={title}
					onChange={(e) => setTitle(e.target.value)}
				/>
			</label>
			<label className="grid gap-1">
				開始（日本時間）
				<input
					className={field}
					type="datetime-local"
					value={start}
					onChange={(e) => setStart(e.target.value)}
				/>
			</label>
			<label className="grid gap-1">
				終了（日本時間）
				<input
					className={field}
					type="datetime-local"
					value={end}
					onChange={(e) => setEnd(e.target.value)}
				/>
			</label>
			<div className="flex gap-2">
				<Button
					disabled={!title.trim() || !start || end <= start}
					onClick={async () => {
						if (
							await run(
								{ type: "write", ref: id, title, start, end, event: entry.event, etag: entry.etag },
								`「${title}」をGoogleカレンダーに${entry.event ? "上書き" : "登録"}しますか？`,
							)
						)
							onClose();
					}}
				>
					保存
				</Button>
				<Button variant="ghost" onClick={onClose}>
					キャンセル
				</Button>
			</div>
		</div>
	);
}
function Week({ item, api, run, edit }: { item: Item; api: CalendarApi; run: Run; edit: boolean }) {
	const [start, setStart] = useState(() =>
		new Date(Date.now() + 32400000).toISOString().slice(0, 10),
	);
	const [entry, setEntry] = useState<Entry>();
	const week = useQuery({
		queryKey: ["my-calendar", item.ref, item.version, start],
		queryFn: () => api.events(item.ref, start),
		enabled: !!start,
		retry: false,
		gcTime: 0,
	});
	return (
		<div className="space-y-3">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<label className="flex flex-wrap items-center gap-2">
					<input
						aria-label="表示開始日"
						type="date"
						className={field}
						value={start}
						onChange={(e) => {
							setEntry(undefined);
							setStart(e.target.value);
						}}
					/>
					から7日間
				</label>
				{edit && (
					<Button
						disabled={!start}
						onClick={() =>
							setEntry({
								title: "",
								start: `${start}T09:00`,
								endExclusive: `${start}T10:00`,
								allDay: false,
							})
						}
					>
						予定を追加
					</Button>
				)}
			</div>
			{entry && (
				<Editor
					key={entry.event ?? "new"}
					entry={entry}
					id={item.ref}
					run={run}
					onClose={() => setEntry(undefined)}
				/>
			)}
			{week.isFetching && <p>予定を確認中…</p>}
			{week.isError && <p role="alert">取得できません。Googleとの連携を確認してください。</p>}
			{week.isSuccess && (
				<>
					{!week.data.events.length && !week.data.truncated && <p>この期間の予定はありません。</p>}
					{week.data.events.map((e) => (
						<div
							className="flex items-center justify-between gap-2 border-l-2 border-primary pl-3"
							key={JSON.stringify(e)}
						>
							<div className="min-w-0">
								<p className="text-sm text-muted-foreground">
									{e.allDay
										? `${e.start}〜${new Date(Date.parse(e.endExclusive) - 86400000).toISOString().slice(0, 10)} 終日`
										: `${e.start}〜${e.endExclusive.slice(0, 10) === e.start.slice(0, 10) ? e.endExclusive.slice(11) : e.endExclusive}`}
								</p>
								<strong className="break-all">{e.title}</strong>
							</div>
							{edit && e.event && (
								<Button variant="ghost" onClick={() => setEntry(e)}>
									変更
								</Button>
							)}
						</div>
					))}
					{week.data.truncated && (
						<p>一部を表示しています。続きはGoogleカレンダーで確認してください。</p>
					)}
				</>
			)}
		</div>
	);
}
function Selection({
	item,
	api,
	run,
	edit,
}: { item: Item; api: CalendarApi; run: Run; edit: boolean }) {
	const [open, setOpen] = useState(false);
	return (
		<div className="space-y-3 border-t pt-4">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<strong className="break-all">{item.label}</strong>
				<select
					className={field}
					aria-label={`${item.label}の共有範囲`}
					value={item.sharing}
					onChange={(e) => {
						const sharing = e.target.value as Sharing;
						run(
							{ type: "share", ref: item.ref, version: item.version, sharing },
							sharing === "busy" || sharing === "details"
								? `「${item.label}」を家族LINEで「${labels[sharing]}」にしますか？ 回答生成時にはAIにも渡ります。`
								: undefined,
						);
					}}
				>
					{Object.entries(labels).map(([key, label]) => (
						<option key={key} value={key}>
							{label}
						</option>
					))}
				</select>
			</div>
			{item.sharing !== "off" && (
				<Button variant="outline" aria-expanded={open} onClick={() => setOpen(!open)}>
					<CalendarDays size={17} />
					{open ? "予定を閉じる" : "予定を見る"}
				</Button>
			)}
			{open && item.sharing !== "off" && <Week item={item} api={api} run={run} edit={edit} />}
		</div>
	);
}
export function CalendarPage({ api }: { api: CalendarApi }) {
	const cache = useQueryClient();
	const settings = useQuery({
		queryKey: ["calendar-settings"],
		queryFn: () => api.settings(),
		retry: false,
		gcTime: 0,
	});
	const [busy, setBusy] = useState(false);
	const [notice, setNotice] = useState(
		location.hash === "#failed"
			? "連携できませんでした。LINEのプロフィール、権限、接続設定を確認してください。"
			: location.hash === "#linked"
				? "連携しました。"
				: "",
	);
	const run: Run = async (action, message) => {
		if (busy || (message && !confirm(message))) return false;
		setBusy(true);
		setNotice("");
		try {
			await api.change(action);
			if (action.type !== "begin") {
				await settings.refetch();
				if (action.type === "write")
					await cache.invalidateQueries({ queryKey: ["my-calendar", action.ref] });
				setNotice("設定を反映しました。");
			}
			return true;
		} catch {
			setNotice("処理を確認できません。再操作の前に画面を更新して確認してください。");
			return false;
		} finally {
			setBusy(false);
		}
	};
	return (
		<>
			<Header section="calendar" />
			<main className="mx-auto max-w-3xl space-y-5 px-4 py-8 sm:px-8">
				<h1 className="text-2xl font-bold">マイカレンダー</h1>
				<p className="flex items-start gap-2 rounded-xl bg-secondary p-4 text-sm">
					<LockKeyhole className="shrink-0" size={18} />
					初期状態は非公開です。家族LINEでは共有した範囲だけを使います。時刻は日本時間です。
				</p>
				{notice && <output className="block rounded-xl bg-warm p-3 text-warm-ink">{notice}</output>}
				{settings.isError && (
					<p role="alert">読み込めませんでした。ログイン状態を確認して再読み込みしてください。</p>
				)}
				{settings.isPending && <p>読み込み中…</p>}
				{settings.isSuccess && (
					<fieldset disabled={busy} className="min-w-0 space-y-5">
						<Connections run={run} data={settings.data} />
						{settings.data.accounts.map((a) => (
							<section key={a.ref} className={card}>
								<h2 className="break-all text-lg font-bold">{a.email}</h2>
								<p className="text-sm text-muted-foreground">
									{a.writable ? "参加者のいない単発の時間指定予定を編集できます。" : "読み取り専用"}
								</p>
								{!a.calendars.length && (
									<p>選べる個人カレンダーがありません。従来の家族用カレンダーは対象外です。</p>
								)}
								{a.calendars.map((item) => (
									<Selection key={item.ref} item={item} api={api} run={run} edit={a.writable} />
								))}
								<Button
									variant="ghost"
									onClick={() =>
										run(
											{ type: "remove", ref: a.ref },
											"このGoogleアカウントの連携を解除しますか？ 予定はGoogleに残ります。",
										)
									}
								>
									このアカウントを解除
								</Button>
							</section>
						))}
					</fieldset>
				)}
			</main>
		</>
	);
}
