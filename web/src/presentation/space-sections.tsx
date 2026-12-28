import { Link } from "@tanstack/react-router";
import { MessagesSquare } from "lucide-react";
import type { SpaceLink, Topic } from "../domain/family";
import { Jump } from "./library-links";
import { Empty, card, dateTime, hint } from "./sections";

export function SpaceSections({ space, hash }: { space: SpaceLink; hash: string }) {
	const root = `space-${space.ref}`;
	const [path] = hash.split(":");
	return (
		<div>
			<Jump view="spaces">スペース一覧</Jump>
			<h2 className="mb-4 text-xl font-bold">{space.title}</h2>
			<nav aria-label="スペース内" className="flex rounded-xl bg-muted p-1">
				{[
					{ label: "概要", target: `${root}.overview` },
					{ label: "資料", target: root },
					{ label: "おしごと", target: `${root}.jobs` },
					{ label: "会話", target: `${root}.topics` },
				].map(({ label, target }) => (
					<Link
						key={label}
						to="/"
						search={{ view: "spaces" }}
						hash={target}
						activeOptions={{ includeHash: true }}
						aria-current={path === target ? "page" : undefined}
						className={`flex min-h-11 flex-1 items-center justify-center rounded-lg text-sm font-semibold ${path === target ? "bg-card text-primary shadow-sm" : "text-muted-foreground hover:text-foreground"}`}
					>
						{label}
					</Link>
				))}
			</nav>
		</div>
	);
}

export function SpaceTopics({ topics }: { topics: Topic[] }) {
	if (!topics.length) return <Empty text="このスペースに関連する会話はありません。" />;
	return (
		<>
			<p className={hint}>おしごとのきっかけになった会話です。開くとその話題全体が表示されます。</p>
			{topics.map((topic) => (
				<Link
					key={topic.ref}
					to="/"
					search={{ view: "topics" }}
					hash={`topic-${topic.ref}`}
					className={`${card} flex items-center gap-3 p-4 hover:border-primary`}
				>
					<MessagesSquare aria-hidden size={20} className="shrink-0 text-primary" />
					<div>
						<h3 className="font-semibold">{topic.title}</h3>
						<p className={hint}>
							{dateTime(topic.updated)} · 関連するおしごと {topic.count}件
						</p>
					</div>
				</Link>
			))}
		</>
	);
}
