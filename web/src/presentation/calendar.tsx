import { useQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { CalendarDays, Link2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { BriefingApi } from "../application/briefings";
import type {
	Action,
	CalendarApi,
	Editors,
	Item,
	Settings,
	Sharing,
} from "../application/calendar";
import { Briefings, RememberedSettings } from "./briefings";
import { calendarNotice } from "./calendar-notice";
import { FamilyProfiles } from "./family-profiles";
import { Button } from "./ui/button";

const labels = {
	off: "非公開",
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
			<div className="flex flex-wrap items-center justify-between gap-2">
				<span>
					自分のプロフィール　<strong>{data.name}</strong>
				</span>
				<Button
					variant="ghost"
					onClick={() =>
						run(
							{ type: "unlink" },
							"プロフィールとすべてのカレンダーの連携を解除しますか？ 家族のプロフィールとGoogleの予定は残ります。",
						)
					}
				>
					プロフィールを解除
				</Button>
			</div>
			<p className="text-sm">
				Googleには予定の編集権限を求めます。新規連携・再連携したカレンダーは非公開になり、LINEでの編集も無効になります。
			</p>
			{data.providers.google ? (
				<Button onClick={() => run({ type: "begin" })}>
					<CalendarDays size={18} />
					Googleカレンダーと連携
				</Button>
			) : (
				<p>Google OAuth の設定が必要です。</p>
			)}
		</section>
	);
}
const permissions = { none: "閲覧のみ", owner: "本人のみ編集可能", family: "家族も編集可能" };
function Selection({ item, run, edit }: { item: Item; run: Run; edit: boolean }) {
	const { ref, version, label, sharing, editors } = item;
	const editable = edit && sharing === "details";
	return (
		<div className="space-y-3 border-t pt-4">
			<strong className="block break-all">{label}</strong>
			<label className="grid gap-1 text-sm">
				家族LINEへの公開範囲
				<select
					className={field}
					value={sharing}
					onChange={(e) => {
						const next = e.target.value as Sharing;
						run(
							{ type: "share", ref, version, sharing: next, editors: "none" },
							next === "off"
								? undefined
								: `「${label}」を家族LINEで「${labels[next]}」にしますか？ 回答生成時にはAIにも渡ります。`,
						);
					}}
				>
					{Object.entries(labels).map(([k, v]) => (
						<option value={k} key={k}>
							{v}
						</option>
					))}
				</select>
			</label>
			{sharing !== "off" && (
				<label className="grid gap-1 text-sm">
					LINEからの操作
					<select
						className={field}
						value={editors}
						disabled={!editable}
						onChange={(e) => {
							const next = e.target.value as Editors;
							run(
								{ type: "share", ref, version, sharing, editors: next },
								next === "none"
									? undefined
									: `「${label}」を「${permissions[next]}」にしますか？ LINEで追加・変更・削除ができます。確認時はカレンダー名と予定が家族に表示されます。`,
							);
						}}
					>
						{Object.entries(permissions).map(([k, v]) => (
							<option value={k} key={k}>
								{v}
							</option>
						))}
					</select>
				</label>
			)}
			{sharing === "busy" && (
				<p className="text-sm text-muted-foreground">時間帯だけの共有では編集できません。</p>
			)}
		</div>
	);
}
export function SettingsDialog({ api, briefings }: { api: CalendarApi; briefings: BriefingApi }) {
	const ref = useRef<HTMLDialogElement>(null);
	const router = useRouter();
	useEffect(() => {
		const dialog = ref.current;
		dialog?.showModal();
		return () => dialog?.close();
	}, []);
	function close() {
		const state = router.state.location.state;
		if ("fromFamilyMenu" in state && state.fromFamilyMenu) router.history.back();
		else
			router.navigate({
				to: "/",
				search: (prev: Record<string, unknown>) => ({ ...prev, settings: undefined }),
				hash: (prev = "") => (prev.startsWith("failed") || prev === "linked" ? "" : prev),
				replace: true,
			});
	}
	return (
		<dialog
			ref={ref}
			aria-labelledby="settings-title"
			onCancel={(e) => {
				e.preventDefault();
				close();
			}}
			className="m-auto max-h-[90dvh] w-[calc(100%-1.5rem)] max-w-xl overscroll-contain rounded-3xl border bg-background text-foreground shadow-xl backdrop:bg-foreground/40 backdrop:backdrop-blur-sm"
		>
			<div className="sticky top-0 z-10 flex items-center justify-between border-b bg-background px-5 py-2">
				<h1 className="text-xl font-bold" id="settings-title">
					設定
				</h1>
				<Button size="icon" variant="ghost" aria-label="設定を閉じる" onClick={close}>
					<X size={20} />
				</Button>
			</div>
			<div className="space-y-4 p-3 sm:p-5">
				<Briefings api={briefings} />
				<RememberedSettings api={briefings} />
				<CalendarContent api={api} />
			</div>
		</dialog>
	);
}

function CheckConnection({ account, api }: { account: string; api: CalendarApi }) {
	const [state, setState] = useState<"idle" | "checking" | "ok" | "failed">("idle");
	async function check() {
		setState("checking");
		try {
			await api.change({ type: "check", ref: account });
			setState("ok");
		} catch {
			setState("failed");
		}
	}
	return (
		<div className="space-y-2">
			<Button variant="outline" disabled={state === "checking"} onClick={check}>
				{state === "checking" ? "確認中…" : "接続を確認"}
			</Button>
			{state === "ok" && (
				<output className="block text-sm">Googleカレンダーに接続できました。</output>
			)}
			{state === "failed" && (
				<output className="block text-sm">
					接続できません。少し待って再度確認し、解消しない場合は再連携してください。
				</output>
			)}
		</div>
	);
}
function CalendarContent({ api }: { api: CalendarApi }) {
	const settings = useQuery({
		queryKey: ["calendar-settings"],
		queryFn: () => api.settings(),
		refetchInterval: (query) => (query.state.data?.linkCode ? 5000 : false),
		retry: false,
		gcTime: 0,
	});
	const [busy, setBusy] = useState(false);
	const [notice, setNotice] = useState(() => calendarNotice(location.hash));
	async function afterChange(action: Action) {
		if (action.type === "begin") return;
		await settings.refetch();
		if (action.type === "issueCode") return;
		setNotice(
			action.type === "link" ? "自分のプロフィールを登録しました。" : "設定を反映しました。",
		);
	}
	const run: Run = async (action, message) => {
		if (busy || (message && !confirm(message))) return false;
		setBusy(true);
		setNotice("");
		try {
			await api.change(action);
			await afterChange(action);
			return true;
		} catch {
			if (action.type === "link") {
				await settings.refetch();
				setNotice("プロフィールが変更されたか、すでに連携済みです。一覧を確認してください。");
			} else setNotice("処理を確認できません。再操作の前に画面を更新して確認してください。");
			return false;
		} finally {
			setBusy(false);
		}
	};
	return (
		<>
			{notice && (
				<output className="block rounded-xl bg-warm p-3 text-warm-ink [overflow-wrap:anywhere]">
					{notice}
				</output>
			)}
			{settings.isError && (
				<p role="alert">読み込めませんでした。ログイン状態を確認して再読み込みしてください。</p>
			)}
			{settings.isPending && <p>読み込み中…</p>}
			{settings.isSuccess && (
				<fieldset disabled={busy} className="min-w-0 space-y-5">
					<FamilyProfiles run={run} data={settings.data} refresh={() => settings.refetch()} />
					{settings.data.name && <Connections run={run} data={settings.data} />}
					{settings.data.accounts.map((a) => (
						<section key={a.ref} className={card}>
							<h2 className="break-all text-lg font-bold">{a.email}</h2>
							<p className="text-sm text-muted-foreground">
								{a.writable
									? "予定名と時間を共有すると、LINEでの編集を許可できます。"
									: "閲覧専用です。編集するには再連携してください。"}
							</p>
							<CheckConnection api={api} account={a.ref} />
							{!a.calendars.length && (
								<p>選べる個人カレンダーがありません。従来の家族用カレンダーは対象外です。</p>
							)}
							{a.calendars.map((item) => (
								<Selection key={item.ref} item={item} run={run} edit={a.writable} />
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
		</>
	);
}
