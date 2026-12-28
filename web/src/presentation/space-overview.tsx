import { CalendarClock } from "lucide-react";
import { groupDays } from "../application/list";
import type { SpaceLink, SpaceOverview } from "../domain/family";
import { Jump, Pages } from "./library-links";
import { badge, card, dateTime, hint } from "./sections";
import { Timeline, useNow } from "./timeline";

const action = {
	reported: "LINEに報告",
	retry: "再試行",
	failed: "失敗",
	quiet: "通知なし",
	created: "作成",
};

export function SpaceSummary({ space, overview }: { space: SpaceLink; overview: SpaceOverview }) {
	return (
		<section className={`${card} p-4`}>
			<div className="flex flex-wrap items-center justify-between gap-x-2">
				<h3 className="flex items-center gap-2 font-bold">
					<CalendarClock size={18} aria-hidden />
					進行中のおしごと
				</h3>
				<Jump view="spaces" hash={`space-${space.ref}.jobs`}>
					すべてのおしごと
				</Jump>
			</div>
			{!overview.active.length && <p className={hint}>現在、進行中のおしごとはありません。</p>}
			{overview.active.map((job) => (
				<div key={job.ref} className="border-t py-2">
					<Jump hash={`run-${job.ref}`}>{job.goal}</Jump>
					<div className={hint}>
						{job.pending === 1 && <span className={badge}>保存待ち</span>}{" "}
						{job.next !== null && `次回 ${dateTime(job.next)}`}
					</div>
				</div>
			))}
		</section>
	);
}

export function Activity({
	overview,
	hash,
	more,
}: { overview: SpaceOverview; hash: string; more: boolean }) {
	const now = useNow();
	const groups = groupDays(
		overview.events.map((e) => ({ ...e, recurrence: e.outcome })),
		now,
		(e) => e.at,
	);
	return (
		<section className={`${card} p-4 sm:p-6`}>
			<h3 className="mb-4 font-bold">活動履歴</h3>
			<Timeline nested groups={groups} at={(e) => e.at}>
				{(e) =>
					e.run ? (
						<div className="space-y-1">
							<p className="font-semibold">{e.title}</p>
							<div className="flex flex-wrap items-center gap-x-4">
								<span className={badge}>{action[e.outcome]}</span>
								{e.key && e.version && e.revision && (
									<Jump hash={`doc-${e.key}.${e.version}.${e.revision}`}>
										第{e.version}版を読む
									</Jump>
								)}
								<Jump hash={`run-${e.run}`}>実行履歴</Jump>
							</div>
						</div>
					) : (
						<p className={hint}>{e.title}</p>
					)
				}
			</Timeline>
			<Pages view="spaces" hash={hash} more={more} />
		</section>
	);
}
