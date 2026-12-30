import { useQuery } from "@tanstack/react-query";
import { Link, useRouterState } from "@tanstack/react-router";
import {
	CalendarDays,
	Clock3,
	House,
	MessagesSquare,
	Moon,
	RefreshCw,
	Settings,
	Sun,
	Wallet,
} from "lucide-react";
import { useEffect, useState } from "react";
import { type LoadPage, MissingItem, SignInRequired } from "../application/list";
import type { PageData, Section } from "../domain/family";
import { JobLibrary, Spaces } from "./library";
import { Mascot } from "./mascot";
import { Schedule } from "./reminders";
import { Collections, Lists, Recurring, Tasks } from "./sections";
import { Topics } from "./topics";
import { Button } from "./ui/button";

const finance = ["assets", "household", "future", "accounts"] as const;
export type AssetView = (typeof finance)[number];
type View = Section | AssetView;
export function isAssetView(view: View): view is AssetView {
	return finance.some((item) => item === view);
}
const sections = {
	assets: { title: "資産", label: "概要" },
	household: { title: "家計", label: "家計" },
	future: { title: "将来の準備", label: "将来" },
	accounts: { title: "家族の口座", label: "口座" },
	reminders: { title: "リマインダー", label: "通知" },
	recurring: { title: "定期通知", label: "定期通知" },
	tasks: { title: "タスク", label: "タスク" },
	topics: { title: "会話", label: "会話" },
	jobs: { title: "おしごと", label: "おしごと" },
	spaces: { title: "スペース", label: "スペース" },
	lists: { title: "共有リスト", label: "リスト" },
	collections: { title: "ごみ・資源", label: "ごみ" },
};
export const assetTitle = (view: AssetView) => sections[view].title;
const groups = [
	{ label: "予定", icon: CalendarDays, views: ["reminders", "recurring", "tasks"] },
	{ label: "暮らし", icon: House, views: ["lists", "collections"] },
	{ label: "資産", icon: Wallet, views: finance },
	{ label: "くろひつじ", icon: MessagesSquare, views: ["spaces", "jobs", "topics"] },
] as const satisfies readonly { label: string; icon: typeof House; views: readonly View[] }[];
const keys = groups.flatMap(({ views }) => views as readonly View[]);
export function parseSection(view: unknown): View {
	return keys.find((key) => key === view) ?? "reminders";
}
function Content({ data, hash }: { data: PageData; hash: string }) {
	if ("reminders" in data) return <Schedule items={data.reminders} />;
	if ("recurring" in data) return <Recurring items={data.recurring} />;
	if ("tasks" in data) return <Tasks tasks={data.tasks} />;
	if ("topics" in data) return <Topics data={data.topics} hash={hash} />;
	if ("jobs" in data) return <JobLibrary data={data} hash={hash} />;
	if ("spaces" in data) return <Spaces data={data.spaces} hash={hash} />;
	if ("lists" in data) return <Lists lists={data.lists} />;
	return <Collections schedule={data.collections} />;
}
function Navigation({ section }: { section: View }) {
	const active = groups.find(({ views }) => views.some((view) => view === section)) ?? groups[0];
	return (
		<div className="mx-auto max-w-4xl px-4 sm:px-8">
			<nav
				aria-label="家族のメニュー"
				className="grid grid-cols-4 gap-1 rounded-2xl bg-muted p-1 last:mb-3"
			>
				{groups.map(({ label, icon: Icon, views }) => (
					<Link
						key={label}
						to="/"
						search={{ view: views[0] }}
						activeOptions={{ includeHash: true }}
						aria-current={active.views === views ? "true" : undefined}
						className={`flex min-h-12 flex-col items-center justify-center gap-1 rounded-xl text-xs font-semibold min-[360px]:text-sm sm:min-h-11 sm:flex-row sm:gap-2 ${active.views === views ? "bg-card text-primary shadow-sm" : "text-muted-foreground hover:text-foreground"}`}
					>
						<Icon size={17} aria-hidden />
						{label}
					</Link>
				))}
			</nav>
			{active.views.length > 1 && (
				<nav aria-label={active.label} className="mt-1 flex justify-center gap-2 sm:gap-6">
					{active.views.map((view) => (
						<Link
							key={view}
							to="/"
							search={{ view }}
							activeOptions={{ includeHash: true }}
							aria-current={view === section ? "page" : undefined}
							className={`flex min-h-11 items-center justify-center border-b-2 px-4 text-sm font-semibold ${view === section ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground"}`}
						>
							{sections[view].label}
						</Link>
					))}
				</nav>
			)}
		</div>
	);
}
export function Header({ section }: { section: View }) {
	const [dark, setDark] = useState(() => matchMedia("(prefers-color-scheme: dark)").matches);
	useEffect(() => {
		document.documentElement.classList.toggle("dark", dark);
	}, [dark]);
	return (
		<header className="border-b bg-card">
			<div className="mx-auto flex h-16 max-w-4xl items-center justify-between px-5 sm:h-18 sm:px-8">
				<div className="flex items-center gap-2 text-lg font-bold tracking-wider">
					<Mascot pose="face" className="size-10" />
					くろひつじ
				</div>
				<div className="flex items-center gap-2">
					<Link
						to="/"
						search={(prev: Record<string, unknown>) => ({ ...prev, settings: "family" })}
						hash={true}
						state={(prev) => ({ ...prev, fromFamilyMenu: true })}
						aria-haspopup="dialog"
						aria-label="声かけ・カレンダー設定"
						className="grid size-11 place-items-center rounded-full bg-secondary text-primary"
					>
						<Settings size={20} aria-hidden />
					</Link>
					<Button
						variant="ghost"
						size="icon"
						className="-mr-2"
						aria-label={dark ? "ライトモードに切り替え" : "ダークモードに切り替え"}
						onClick={() => setDark(!dark)}
					>
						{dark ? <Sun size={21} /> : <Moon size={21} />}
					</Button>
				</div>
			</div>
			<Navigation section={section} />
		</header>
	);
}

export function Portal({ load, section }: { load: LoadPage; section: Section }) {
	const hash = useRouterState({ select: (s) => s.location.hash });
	const query = useQuery({
		queryKey: ["family", section, hash],
		queryFn: () => load(section, hash),
		retry: false,
		refetchInterval: 60000,
		gcTime: 0,
	});
	useEffect(() => {
		document.title = `${hash.startsWith("doc-") ? "資料" : sections[section].title} | くろひつじ`;
	}, [section, hash]);
	const login = query.error instanceof SignInRequired;
	return (
		<>
			<Header section={section === "jobs" && hash.startsWith("doc-") ? "spaces" : section} />
			<main className="mx-auto max-w-4xl px-4 pt-7 pb-14 sm:px-8 sm:pt-10">
				<div className="mb-4 flex items-center justify-between sm:mb-6">
					<h1 className="text-2xl font-bold tracking-tight sm:text-3xl">
						{hash.startsWith("doc-") ? "資料" : sections[section].title}
					</h1>
					<Button variant="outline" disabled={query.isFetching} onClick={() => query.refetch()}>
						<RefreshCw size={16} className={query.isFetching ? "animate-spin" : ""} />
						更新
					</Button>
				</div>
				{query.isPending && (
					<output className="block py-14 text-center text-sm text-muted-foreground">
						<Mascot pose="thinking" className="mx-auto mb-4 size-28" />
						読み込み中…
					</output>
				)}
				{query.isError && (
					<div role="alert" className="space-y-4 rounded-2xl border bg-card p-6 text-center">
						<Mascot pose="sorry" className="mx-auto size-28" />
						<p>
							{login
								? "ログイン状態とアクセス権を確認してください。"
								: query.error instanceof MissingItem
									? "削除済みか、保存期限が切れています。"
									: `${sections[section].title}を取得できませんでした。`}
						</p>
						<Button onClick={() => (login ? location.reload() : query.refetch())}>
							{login ? "再ログイン" : "もう一度試す"}
						</Button>
					</div>
				)}
				{query.isSuccess && <Content key={section + hash} data={query.data} hash={hash} />}
				<footer className="mt-7 flex items-center justify-center gap-1.5 text-xs text-muted-foreground">
					<Clock3 size={14} />
					日本時間（JST）<span>·</span>
					{section === "collections" ? "収集カレンダー" : "登録や変更はLINEから"}
				</footer>
			</main>
		</>
	);
}
