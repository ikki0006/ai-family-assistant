import { Link } from "@tanstack/react-router";
import { ChevronRight, FolderOpen, MessagesSquare } from "lucide-react";
import { groupDays } from "../application/list";
import type { TopicPage } from "../domain/family";
import { Jump, Pages } from "./library-links";
import { Empty, badge, card, dateTime, hint } from "./sections";
import { Timeline, useNow } from "./timeline";

function Conversation({ messages }: { messages: TopicPage["messages"] }) {
	const now = useNow();
	const rows = messages.map((m) => ({ ...m, title: m.text, recurrence: m.role }));
	if (!rows.length)
		return <p className={hint}>この話題に表示できる原文はありません。原文の保存期間は30日です。</p>;
	return (
		<Timeline groups={groupDays(rows, now, (m) => m.at)} at={(m) => m.at} nested>
			{(m) => (
				<div className={`mt-2 rounded-2xl p-4 ${m.role === "assistant" ? "bg-secondary" : card}`}>
					<p className="mb-1 text-xs font-bold text-primary">
						{m.role === "assistant" ? "くろひつじ" : "家族"}
					</p>
					<p className="whitespace-pre-wrap text-sm leading-7">{m.text}</p>
					{m.role === "assistant" && !!m.sources?.length && (
						<p className="mt-3 border-t border-primary/20 pt-2 text-xs font-semibold text-primary">
							回答時に参照　{m.sources.join("・")}
						</p>
					)}
				</div>
			)}
		</Timeline>
	);
}

function Related({ jobs }: { jobs: TopicPage["jobs"] }) {
	return (
		<div className="space-y-2">
			{jobs.map((job) => (
				<article key={job.ref} className={`${card} px-4 py-2`}>
					<Jump hash={`run-${job.ref}`}>{job.goal}</Jump>
					<div className="flex flex-wrap gap-x-5 text-sm">
						{job.spaceRef && job.space && (
							<Jump view="spaces" hash={`space-${job.spaceRef}`}>
								<FolderOpen aria-hidden size={16} />
								{job.space}
							</Jump>
						)}
						{job.document && <Jump hash={`doc-${job.document}`}>資料の最新版を読む</Jump>}
					</div>
				</article>
			))}
		</div>
	);
}

export function Topics({ data, hash }: { data: TopicPage; hash: string }) {
	const { selected, items, jobs, messages } = data;
	const related = hash.startsWith("related-");
	return (
		<div className="space-y-4 [overflow-wrap:anywhere]">
			{selected ? (
				<>
					<Jump view="topics">会話一覧</Jump>
					<h2 className="text-xl font-bold">{selected.title}</h2>
					{related ? (
						<>
							<Jump view="topics" hash={`topic-${selected.ref}`}>
								会話に戻る
							</Jump>
							<Related jobs={jobs} />
						</>
					) : (
						<>
							<section className="rounded-2xl bg-secondary p-5">
								<h3 className="mb-2 font-bold text-primary">くろひつじの要約</h3>
								<p className="whitespace-pre-wrap text-sm leading-7">
									{selected.summary || "この話題はまだ要約されていません。"}
								</p>
							</section>
							{jobs.length > 0 && (
								<section>
									<h3 className="mb-2 font-bold">関連するおしごと・資料</h3>
									<Related jobs={jobs.slice(0, 3)} />
									{selected.count > 3 && (
										<Jump view="topics" hash={`related-${selected.ref}`}>
											関連するおしごとをすべて見る（{selected.count}件）
										</Jump>
									)}
								</section>
							)}
							<section>
								<h2 className="mb-3 text-lg font-bold">会話履歴</h2>
								<Conversation messages={messages} />
							</section>
						</>
					)}
				</>
			) : (
				<>
					<p className={hint}>
						LINEのやりとりを話題ごとにまとめています。原文は30日、要約は原則180日間残ります。
					</p>
					{!items.length && <Empty text="まだ表示できる話題はありません。" />}
					{items.map((t) => (
						<Link
							key={t.ref}
							to="/"
							search={{ view: "topics" }}
							hash={`topic-${t.ref}`}
							className={`${card} flex items-center gap-3 p-4 hover:border-primary`}
						>
							<MessagesSquare className="shrink-0 text-primary" size={21} aria-hidden />
							<div className="min-w-0 flex-1">
								<h2 className="line-clamp-2 font-semibold">{t.title}</h2>
								<div className="mt-2 flex flex-wrap items-center gap-2">
									<span className={hint}>{dateTime(t.updated)}</span>
									{t.count > 0 && <span className={badge}>おしごと {t.count}件</span>}
								</div>
							</div>
							<ChevronRight className="shrink-0" size={17} aria-hidden />
						</Link>
					))}
				</>
			)}
			<Pages view="topics" hash={hash} more={data.more} />
		</div>
	);
}
