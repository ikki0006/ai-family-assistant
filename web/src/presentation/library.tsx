import { Link } from "@tanstack/react-router";
import { ChevronRight, FileText, FolderOpen } from "lucide-react";
import { groupDays } from "../application/list";
import type { Edition, PageData, Research, SpacePage } from "../domain/family";
import { Changes } from "./changes";
import { Jump, Pages } from "./library-links";
import { Report } from "./report";
import { ReportBody } from "./report-body";
import { Empty, badge, card, dateTime, hint } from "./sections";
import { Activity, SpaceSummary } from "./space-overview";
import { SpaceSections, SpaceTopics } from "./space-sections";
import { Timeline, useNow } from "./timeline";

const jobLabels = {
	waiting: "回答待ち",
	scheduled: "予約中",
	running: "調査中",
	failed: "要確認",
	cancelled: "停止済み",
	completed: "完了",
};
const runLabels = { reported: "LINEに報告", quiet: "通知なし", retry: "再試行", failed: "失敗" };
function JobStatus({ job }: { job: Research }) {
	const incomplete = job.status === "failed" && job.progress?.incomplete;
	return (
		<>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h2 className="font-bold">{job.goal}</h2>
				<span className={badge}>{incomplete ? "条件未達" : jobLabels[job.status]}</span>
			</div>
			<JobMeta job={job} />
			{incomplete && (
				<p className={hint}>承認された範囲では完了条件を確認できず、資料は更新していません。</p>
			)}
			{job.origin && (
				<p className={hint}>
					{
						{
							assistant: "くろひつじからの提案",
							family: "家族からの依頼",
							recurring: "定期調査",
						}[job.origin]
					}
				</p>
			)}
			{job.progress && !incomplete && (
				<ol className={hint}>
					{job.progress.steps.map((title, i) => (
						<li key={`${title}-${job.progress?.steps.slice(0, i).join("|")}`}>
							{i < (job.progress?.done ?? 0) || job.status === "completed"
								? "✓"
								: i === job.progress?.done
									? "→"
									: "・"}{" "}
							{title}
						</li>
					))}
				</ol>
			)}
			{job.next !== null && (
				<p className="text-sm">
					次回　{dateTime(job.next)}　<span className={hint}>残り{job.remaining}回</span>
				</p>
			)}
			{job.status === "failed" && !incomplete && (
				<p className={hint}>調査または配信に失敗しました。LINEで改めて依頼してください。</p>
			)}
		</>
	);
}
export function ResearchJobs({ jobs }: { jobs: import("../domain/family").Research[] }) {
	if (!jobs.length)
		return (
			<Empty text="まだおしごとはありません。LINEで「明日の朝9時に週末のイベントを調べて」と頼んでみてください。" />
		);
	return (
		<div className="space-y-4">
			<p className={hint}>
				おしごとの進み具合と資料を確認できます。質問への回答や資料の修正はLINEからどうぞ。
			</p>
			{jobs.map((job, index) => (
				<section
					key={job.ref ?? `${job.goal}-${index}`}
					className={`${card} space-y-3 p-5 [overflow-wrap:anywhere]`}
				>
					<JobStatus job={job} />
					{job.document ? (
						<Report
							goal={job.goal}
							checked={job.checked}
							first={index === 0}
							report={job.document}
						/>
					) : (
						!job.published &&
						!job.events &&
						job.last &&
						job.checked !== null && (
							<div className="space-y-2 rounded-xl bg-muted p-4">
								<h3 className={hint}>前回の結果　{dateTime(job.checked)}</h3>
								<ReportBody
									data={{ goal: job.goal, checked: job.checked, version: null, markdown: job.last }}
								/>
							</div>
						)
					)}
					{job.events ? (
						<RunHistory job={job} events={job.events} />
					) : job.ref ? (
						<Jump hash={`run-${job.ref}`}>実行履歴を見る</Jump>
					) : (
						job.history.length > 0 && (
							<details className="border-t pt-3 text-sm">
								<summary className="cursor-pointer font-semibold">実行履歴</summary>
								<ul className="mt-2 divide-y">
									{job.history.map((run, i) => (
										<li key={`${run.at}-${i}`} className="flex justify-between gap-2 py-2">
											<span className={hint}>{dateTime(run.at)}</span>
											<span>{runLabels[run.outcome]}</span>
										</li>
									))}
								</ul>
							</details>
						)
					)}
				</section>
			))}
		</div>
	);
}

function SpaceCards({ items }: { items: SpacePage["items"] }) {
	if (!items.length) return null;
	return (
		<div className="grid gap-3 sm:grid-cols-2">
			{items.map((s) => (
				<Link
					key={s.ref}
					to="/"
					search={{ view: "spaces" }}
					hash={`space-${s.ref}.overview`}
					className={`${card} flex items-center gap-4 p-5 hover:border-primary`}
				>
					<span className="rounded-xl bg-secondary p-3 text-primary">
						<FolderOpen aria-hidden size={23} />
					</span>
					<div className="flex-1">
						<h2 className="font-bold">{s.title}</h2>
						<p className={hint}>
							資料 {s.count}件{s.pending > 0 && ` · 保存待ち ${s.pending}件`}
						</p>
					</div>
					<ChevronRight size={18} aria-hidden />
				</Link>
			))}
		</div>
	);
}

export function Spaces({ data, hash }: { data: SpacePage; hash: string }) {
	const { selected, items, documents, pending = [] } = data;
	const all = hash.split(":")[0] === "documents";
	if (selected && (data.jobs || data.topics))
		return (
			<div className="space-y-4 [overflow-wrap:anywhere]">
				<SpaceSections space={selected} hash={hash} />
				{data.topics && <SpaceTopics topics={data.topics} />}
				{data.jobs &&
					(data.jobs.length ? (
						<ResearchJobs jobs={data.jobs} />
					) : (
						<Empty text="このスペースにはまだおしごとがありません。" />
					))}
				<Pages hash={hash} more={data.more} view="spaces" />
			</div>
		);
	return (
		<div className="space-y-4 [overflow-wrap:anywhere]">
			{selected ? (
				<SpaceSections space={selected} hash={hash} />
			) : (
				<>
					<nav aria-label="資料の表示" className="flex rounded-xl bg-muted p-1">
						{[
							{ label: "保存先別", hash: "" },
							{ label: "すべての資料", hash: "documents" },
						].map((tab) => (
							<Link
								key={tab.label}
								to="/"
								search={{ view: "spaces" }}
								hash={tab.hash}
								activeOptions={{ includeHash: true }}
								aria-current={all === !!tab.hash ? "page" : undefined}
								className={`flex min-h-11 flex-1 items-center justify-center rounded-lg text-sm font-semibold ${all === !!tab.hash ? "bg-card text-primary shadow-sm" : "text-muted-foreground"}`}
							>
								{tab.label}
							</Link>
						))}
					</nav>
					<p className={hint}>
						{all
							? "保存先のない資料も含め、最新版を更新順に表示します。"
							: "テーマごとに資料、おしごと、関連する会話を確認できます。"}
					</p>
				</>
			)}
			{!all && !selected && !items.length && (
				<Empty text="スペースはまだありません。「すべての資料」で保存先のない資料も確認できます。" />
			)}
			{selected && data.overview && (
				<>
					<SpaceSummary space={selected} overview={data.overview} />
					<div className="flex items-center justify-between">
						<h3 className="font-bold">最近の資料</h3>
						<Jump view="spaces" hash={`space-${selected.ref}`}>
							資料一覧
						</Jump>
					</div>
				</>
			)}
			<SpaceCards items={items} />
			{pending.map((item) => (
				<div key={item.ref} className={`${card} px-4 py-3`}>
					<span className={badge}>保存待ち</span>
					<div>
						<Jump hash={`run-${item.ref}`}>{item.goal}</Jump>
					</div>
				</div>
			))}
			{all && !documents.length && <Empty text="まだ資料はありません。" />}
			{selected && !pending.length && !documents.length && (
				<Empty text="保存済みの資料はまだありません。" />
			)}
			{documents.map((d) => (
				<Link
					key={d.key}
					to="/"
					search={{ view: "jobs" }}
					hash={`doc-${d.key}`}
					className={`${card} flex items-center gap-3 p-4 hover:border-primary`}
				>
					<FileText className="shrink-0 text-primary" aria-hidden size={20} />
					<div className="flex-1">
						{all && <span className={badge}>{d.space ?? "未分類"}</span>}
						<h3 className="font-semibold">{d.title}</h3>
						<p className={hint}>
							第{d.version}版 {d.checked !== null && ` · ${dateTime(d.checked)} 更新`}
						</p>
					</div>
					<ChevronRight size={18} aria-hidden />
				</Link>
			))}
			{data.overview ? (
				<Activity overview={data.overview} hash={hash} more={data.more} />
			) : (
				<Pages hash={hash} more={data.more} view="spaces" />
			)}
		</div>
	);
}
function versionHash(key: string, v: Pick<Edition, "version" | "ref">) {
	return `doc-${key}.${v.version}.${v.ref}`;
}
function JobMeta({ job }: { job: Research }) {
	return (
		<div className="flex flex-wrap items-center gap-x-5 text-sm">
			{job.space && (
				<Jump view="spaces" hash={`space-${job.space.ref}`}>
					<FolderOpen size={16} />
					{job.space.title}
				</Jump>
			)}
			{job.topic && (
				<Jump view="topics" hash={`topic-${job.topic}`}>
					元の会話
				</Jump>
			)}
			{job.ref && !job.events && job.history[0] && (
				<span className={hint}>
					{dateTime(job.history[0].at)} · {runLabels[job.history[0].outcome]}
				</span>
			)}
			{job.published && (
				<Jump hash={versionHash(job.published.key, job.published)}>
					資料を読む（第{job.published.version}版）
				</Jump>
			)}
			{job.document && job.edition && (
				<Jump hash={versionHash(job.document.key, job.edition)}>
					第{job.edition.version}版と版履歴
				</Jump>
			)}
		</div>
	);
}
function RunHistory({ job, events }: { job: Research; events: NonNullable<Research["events"]> }) {
	const now = useNow();
	const rows = events.map((e) => ({ ...e, title: runLabels[e.outcome], recurrence: "" }));
	return (
		<div className="border-t pt-4">
			<h3 className="mb-4 font-bold">実行履歴</h3>
			{!rows.length && <p className={hint}>このページに実行記録はありません。</p>}
			<Timeline groups={groupDays(rows, now, (e) => e.at)} at={(e) => e.at} nested>
				{(e) => (
					<>
						<p className="font-semibold">{e.title}</p>
						{e.published && (
							<Jump hash={versionHash(e.published.key, e.published)}>
								追記した第{e.published.version}版を読む
							</Jump>
						)}
						{e.body === null ? (
							!e.published && <p className={hint}>本文の記録なし</p>
						) : job.document && job.edition ? (
							<Jump hash={versionHash(job.document.key, job.edition)}>
								第{job.edition.version}版を読む
							</Jump>
						) : (
							<details className="mt-2 rounded-xl bg-muted p-3">
								<summary className="cursor-pointer text-sm font-semibold">この回の結果</summary>
								<ReportBody
									data={{ goal: job.goal, version: null, checked: e.at, markdown: e.body }}
								/>
							</details>
						)}
					</>
				)}
			</Timeline>
		</div>
	);
}
type Jobs = Extract<PageData, { jobs: Research[] }>;
function Reader({
	job,
	versions,
	latest,
	previous,
}: { previous: string | undefined; job: Research; versions: Edition[]; latest: number }) {
	const doc = job.document;
	if (!doc) return null;
	return (
		<div className="space-y-4 [overflow-wrap:anywhere]">
			<div className="flex flex-wrap items-center gap-x-5">
				{job.space && (
					<Jump view="spaces" hash={`space-${job.space.ref}`}>
						<FolderOpen size={16} />
						{job.space.title}
					</Jump>
				)}
				{job.ref ? (
					<Jump hash={`run-${job.ref}`}>この版の実行履歴</Jump>
				) : (
					<p className={hint}>実行履歴の保存期間が終了しました。</p>
				)}
			</div>
			<section className={`${card} space-y-4 p-5 sm:p-7`}>
				<div className="flex flex-wrap items-center gap-3">
					<span className={badge}>
						第{doc.version}版{doc.version === latest ? " · 最新" : ""}
					</span>
					{job.checked !== null && <span className={hint}>{dateTime(job.checked)}</span>}
					{doc.version !== latest && <Jump hash={`doc-${doc.key}`}>最新版を読む</Jump>}
				</div>
				<h2 className="text-lg font-bold">{job.goal}</h2>
				{previous !== undefined && (
					<Changes previous={previous} current={doc.markdown} version={doc.version} />
				)}
				{job.space && doc.version < latest && (
					<div className="rounded-xl bg-muted p-4 text-sm leading-relaxed">
						<p>
							この版に戻すには、LINEでくろひつじをメンションして次の文を送ってください。承認後に新しい版が追加されます。
						</p>
						<code className="mt-2 block select-all font-semibold">
							資料復元 #{doc.key.slice(0, 8)} {doc.version}
						</code>
					</div>
				)}
				<ReportBody
					data={{
						goal: job.goal,
						checked: job.checked,
						version: doc.version,
						markdown: doc.markdown,
					}}
				/>
			</section>
			<section className={`${card} p-5`}>
				<h2 className="mb-2 font-bold">版履歴</h2>
				<ol className="divide-y">
					{versions.map((v) => (
						<li key={v.ref}>
							<Link
								to="/"
								search={{ view: "jobs" }}
								hash={versionHash(doc.key, v)}
								className="flex items-center gap-3 py-3 hover:text-primary"
							>
								<span className={badge}>第{v.version}版</span>
								<div className="flex-1 text-sm">
									{v.goal}
									<p className={hint}>{v.checked !== null && dateTime(v.checked)}</p>
								</div>
								{doc.version === v.version ? (
									<span className="text-xs font-bold text-primary">表示中</span>
								) : (
									<ChevronRight size={16} aria-hidden />
								)}
							</Link>
						</li>
					))}
				</ol>
			</section>
		</div>
	);
}
export function JobLibrary({ data, hash }: { data: Jobs; hash: string }) {
	const first = data.jobs[0];
	return (
		<>
			{hash.startsWith("run-") ? (
				<Jump>おしごと一覧</Jump>
			) : (
				hash.startsWith("doc-") && (
					<div className="mb-3 flex flex-wrap gap-x-5">
						<Jump view="spaces">スペースを開く</Jump>
						<Jump view="spaces" hash="documents">
							すべての資料
						</Jump>
					</div>
				)
			)}
			{data.versions && data.latest && first ? (
				<Reader
					job={first}
					previous={data.previous}
					versions={data.versions}
					latest={data.latest}
				/>
			) : (
				<ResearchJobs jobs={data.jobs} />
			)}
			<Pages hash={hash} more={!!data.more} />
		</>
	);
}
