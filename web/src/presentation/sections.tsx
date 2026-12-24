import { ChevronDown, ListChecks, NotebookText, Pause, Recycle, Repeat2 } from "lucide-react";
import type { CollectionCalendar, SharedList, Task } from "../domain/family";
import { type Reminder, calendar, clock, startText } from "../domain/reminder";
import { Mascot } from "./mascot";

const card = "rounded-2xl border bg-card";
const hint = "text-sm leading-relaxed text-muted-foreground";
const badge =
	"inline-flex items-center gap-1 rounded-full bg-secondary px-3 py-1 text-xs font-semibold text-primary";
function Empty({ text }: { text: string }) {
	return (
		<div className={`${card} p-10 text-center`}>
			<Mascot pose="default" className="mx-auto mb-4 size-24" />
			<p className={hint}>{text}</p>
		</div>
	);
}
function dateTime(at: number) {
	const day = calendar(at, Date.now());
	return `${day.label || day.date} ${clock(at)}`;
}

export function Recurring({ items }: { items: Reminder[] }) {
	if (!items.length) return <Empty text="繰り返しのリマインダーはありません。" />;
	return (
		<div className="space-y-6">
			{(["active", "paused"] as const).map((status) => {
				const paused = status === "paused";
				const rows = items.filter((r) => r.status === status);
				if (!rows.length) return null;
				return (
					<section key={status}>
						<h2 className="mb-3 font-bold">
							{paused ? "停止中" : "通知予定"} <span className={hint}>{rows.length}件</span>
						</h2>
						<ul className={`${card} divide-y`}>
							{rows.map((r, i) => (
								<li key={`${r.title}-${i}`} className="flex items-start gap-3 p-5">
									<span className="grid size-10 shrink-0 place-items-center rounded-full bg-secondary text-primary">
										{paused ? <Pause size={18} /> : <Repeat2 size={18} />}
									</span>
									<div className="min-w-0 flex-1 space-y-1">
										<div className="flex flex-wrap items-center justify-between gap-2">
											<h3 className="font-bold">{r.title}</h3>
											<span className={badge}>{r.recurrence}</span>
										</div>
										<p className={hint}>
											{paused ? "停止時の予定" : "次回"}
											{"　"}
											{calendar(r.notificationAt, Date.now()).date} {clock(r.notificationAt)}
										</p>
										{r.eventAt !== null && <p className={hint}>{startText(r)}</p>}
									</div>
								</li>
							))}
						</ul>
					</section>
				);
			})}
		</div>
	);
}

export function Tasks({ tasks }: { tasks: Task[] }) {
	if (!tasks.length) return <Empty text="登録されたタスクはありません。" />;
	return (
		<div className="space-y-4">
			<p className={hint}>期限を過ぎたタスクは、完了するまで毎日LINEでお知らせします。</p>
			{tasks.map((task, i) => (
				<section key={`${task.title}-${i}`} className={`${card} p-5`}>
					<div className="mb-4 flex flex-wrap items-center gap-2">
						<ListChecks className="text-primary" size={21} />
						<h2 className="font-bold">{task.title}</h2>
						<span className={badge}>{task.recurrence}</span>
						{task.status === "paused" && <span className={hint}>通知停止中</span>}
					</div>
					<ul className="divide-y border-t">
						{task.members.map((m, j) => (
							<li
								key={`${m.name}-${j}`}
								className="flex flex-wrap items-center justify-between gap-2 pt-3 pb-3 text-sm last:pb-0"
							>
								<span className="font-semibold">{m.name}</span>
								<div className="flex flex-wrap items-center gap-2">
									{m.pending > 0 && (
										<span className="rounded-full bg-warm px-3 py-1 text-xs font-bold text-warm-ink">
											未完了 {m.pending}件
										</span>
									)}
									<span className="text-muted-foreground">
										{m.dueAt === null
											? "完了"
											: `${m.pending > 1 ? "最初の期限" : "期限"}　${dateTime(m.dueAt)}`}
									</span>
								</div>
							</li>
						))}
					</ul>
				</section>
			))}
		</div>
	);
}

export function Lists({ lists }: { lists: SharedList[] }) {
	if (!lists.length) return <Empty text="共有リストはまだありません。" />;
	return (
		<div className="space-y-4">
			{lists.map((list, i) => (
				<details className={`group ${card}`} key={list.name} open={i === 0}>
					<summary className="flex cursor-pointer items-center gap-3 p-5">
						<NotebookText className="shrink-0 text-primary" size={20} />
						<span className="flex-1 font-bold">{list.name}</span>
						<span className={badge}>{list.items.length}件</span>
						<ChevronDown size={18} className="group-open:rotate-180" />
					</summary>
					{!list.items.length && (
						<p className="px-5 pb-5 text-sm text-muted-foreground">項目はありません。</p>
					)}
					<ol className="mx-5 divide-y border-t">
						{list.items.map((item, j) => (
							<li key={`${item.text}-${j}`} className="flex gap-3 py-4">
								<span className="grid size-6 shrink-0 place-items-center rounded-full bg-muted text-xs font-semibold">
									{j + 1}
								</span>
								<div>
									<p className="whitespace-pre-wrap font-semibold">{item.text}</p>
									{item.note && <p className={`mt-1 whitespace-pre-wrap ${hint}`}>{item.note}</p>}
								</div>
							</li>
						))}
					</ol>
				</details>
			))}
		</div>
	);
}
function hour(value: number) {
	return `${String(value).padStart(2, "0")}:00`;
}
export function Collections({ schedule }: { schedule: CollectionCalendar | null }) {
	if (!schedule) return <Empty text="収集カレンダーは未登録です。" />;
	const { today, days, rules, hours, validFrom, validThrough } = schedule;
	if (today > validThrough)
		return <Empty text={`収集カレンダーは${validThrough}で期限切れです。`} />;
	return (
		<div className="space-y-6">
			<div className="flex items-center gap-4 rounded-2xl bg-highlight p-5 text-highlight-ink">
				<Recycle size={30} className="shrink-0" />
				<div>
					<p className="text-sm font-semibold">LINEの通知時刻</p>
					<p className="mt-1 font-bold sm:text-xl">
						前日 {hour(hours.evening)} ・ 当日 {hour(hours.morning)}
					</p>
				</div>
			</div>
			<section>
				<h2 className="mb-3 font-bold">今日から2週間の収集予定</h2>
				{!days.length && <p className={hint}>この期間に登録された収集予定はありません。</p>}
				<ul className={`${card} divide-y empty:hidden`}>
					{days.map((day) => {
						const d = calendar(Date.parse(day.date), Date.parse(today));
						return (
							<li className="flex flex-wrap items-center gap-x-5 gap-y-2 px-5 py-4" key={day.date}>
								<time className="min-w-24 text-sm font-semibold" dateTime={day.date}>
									{d.date}
									{d.label && <span className="ml-1 text-primary">{d.label}</span>}
								</time>
								<span className="font-bold">
									{day.unconfirmed
										? "年末年始の特別日程は未確認"
										: day.labels.join("・") || "収集なし"}
								</span>
							</li>
						);
					})}
				</ul>
			</section>
			<section>
				<h2 className="mb-3 font-bold">通常の収集日</h2>
				<ul className="space-y-2">
					{rules.map((r, i) => (
						<li key={`${r.label}-${i}`} className="flex flex-wrap justify-between gap-1 text-sm">
							<span>{r.label}</span>
							<span className="font-semibold">
								{r.weeks ? `第${r.weeks.join("・")}` : "毎週"}
								{"日月火水木金土"[r.weekday]}曜日
							</span>
						</li>
					))}
				</ul>
				<p className={`mt-4 ${hint}`}>
					有効期間　{validFrom} 〜 {validThrough}
				</p>
			</section>
		</div>
	);
}
