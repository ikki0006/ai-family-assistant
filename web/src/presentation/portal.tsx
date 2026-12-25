import { useQuery } from "@tanstack/react-query";
import { Link, useRouterState } from "@tanstack/react-router";
import {
	Bell,
	Clock3,
	FolderOpen,
	ListChecks,
	MessagesSquare,
	Moon,
	NotebookText,
	Recycle,
	RefreshCw,
	Repeat2,
	Search,
	Sun,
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

const sections = {
	reminders: { title: "リマインダー", label: "通知", icon: Bell },
	recurring: { title: "定期通知", label: "定期通知", icon: Repeat2 },
	tasks: { title: "タスク", label: "タスク", icon: ListChecks },
	topics: { title: "会話", label: "会話", icon: MessagesSquare },
	jobs: { title: "お願い", label: "お願い", icon: Search },
	spaces: { title: "スペース", label: "スペース", icon: FolderOpen },
	lists: { title: "共有リスト", label: "リスト", icon: NotebookText },
	collections: { title: "ごみ・資源", label: "ごみ", icon: Recycle },
};
const keys = Object.keys(sections) as Section[];
export function parseSection(view: unknown): Section {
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
function Header({ section }: { section: Section }) {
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
			<nav
				aria-label="家族のメニュー"
				className="mx-auto grid max-w-4xl grid-cols-4 gap-1 px-3 pb-3 sm:grid-cols-8 sm:px-5"
			>
				{keys.map((key) => {
					const { icon: Icon, label } = sections[key];
					return (
						<Link
							key={key}
							to="/"
							search={{ view: key }}
							aria-current={key === section ? "page" : undefined}
							className={`flex min-h-11 flex-row items-center justify-center gap-1 rounded-xl text-xs font-semibold sm:min-h-14 sm:flex-col sm:text-sm ${key === section ? "bg-secondary text-primary" : "text-muted-foreground hover:bg-muted"}`}
						>
							<Icon size={18} aria-hidden />
							{label}
						</Link>
					);
				})}
			</nav>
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
		document.title = `${sections[section].title} | くろひつじ`;
	}, [section]);
	const login = query.error instanceof SignInRequired;
	return (
		<>
			<Header section={section} />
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
