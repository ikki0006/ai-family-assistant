import { Bell, BellRing, CalendarClock, Repeat2, Search, X } from "lucide-react";
import { useState } from "react";
import { listView } from "../application/list";
import { type Reminder, type Status, calendar, clock, startText } from "../domain/reminder";
import { Mascot } from "./mascot";
import { ReminderTimeline, useNow } from "./timeline";
import { Button } from "./ui/button";

const labels = { active: "通知予定", paused: "停止中", done: "終了" };
const empty = {
	active: "次の通知をLINEで登録すると、ここに表示されます。",
	paused: "停止中のリマインダーはありません。",
	done: "終了したリマインダーはありません。",
};

function Next({ item, now }: { item: Reminder; now: number }) {
	const day = calendar(item.notificationAt, now);
	return (
		<section
			aria-label="次の通知"
			className="relative isolate flex min-h-46 items-center overflow-hidden rounded-3xl bg-highlight px-5 py-5 text-highlight-ink sm:min-h-53 sm:px-8"
		>
			<div className="meadow pointer-events-none absolute right-0 bottom-0 -z-10 aspect-[430/234] w-3/5 max-w-105 sm:w-1/2">
				<Mascot
					pose="welcome"
					className="absolute bottom-[10%] left-[61%] w-[56%] max-w-44 -translate-x-1/2 sm:max-w-46"
				/>
			</div>
			<div className="w-3/5 sm:w-1/2">
				<h2 className="flex items-center gap-2 text-sm font-bold text-highlight-label">
					<BellRing size={17} />
					次の通知
				</h2>
				<div className="mt-3 flex flex-col gap-1">
					<span className="text-sm font-semibold sm:text-base">
						{day.label} {day.date}
					</span>
					<strong className="text-4xl font-bold tracking-tight sm:text-5xl">
						{clock(item.notificationAt)}
					</strong>
				</div>
				<p className="mt-2 font-bold text-base leading-relaxed sm:text-xl">{item.title}</p>
				<div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs font-semibold text-highlight-label sm:text-sm">
					{item.eventAt !== null && (
						<span className="flex items-center gap-1">
							<CalendarClock size={15} />
							{startText(item)}
						</span>
					)}
					{item.recurring && (
						<span className="flex items-center gap-1">
							<Repeat2 size={15} />
							{item.recurrence}
						</span>
					)}
				</div>
			</div>
		</section>
	);
}

export function Schedule({ items }: { items: Reminder[] }) {
	const [status, setStatus] = useState<Status>("active");
	const [search, setSearch] = useState("");
	const [searching, toggle] = useState(false);
	const now = useNow();
	const { counts, groups, featured } = listView(items, status, search, now);
	return (
		<>
			<div className="mb-5 flex items-center justify-between gap-1 border-b sm:mb-6">
				<div className="flex gap-3 sm:gap-7">
					{(["active", "paused", "done"] as const).map((key) => (
						<button
							type="button"
							key={key}
							aria-pressed={status === key}
							onClick={() => setStatus(key)}
							className="flex min-h-12 items-center gap-1 border-b-2 border-transparent text-[13px] font-semibold text-muted-foreground aria-pressed:border-primary aria-pressed:text-primary sm:gap-2 sm:text-base"
						>
							{labels[key]}
							<span className="rounded-full bg-muted px-1.5 text-xs leading-5">{counts[key]}</span>
						</button>
					))}
				</div>
				<Button
					size="icon"
					variant="ghost"
					className="-mr-2"
					aria-label={searching ? "検索を閉じる" : "検索"}
					aria-expanded={searching}
					onClick={() => {
						toggle(!searching);
						setSearch("");
					}}
				>
					{searching ? <X size={21} /> : <Search size={21} />}
				</Button>
			</div>
			{searching && (
				<input
					type="search"
					placeholder="リマインダーを検索"
					aria-label="リマインダーを検索"
					value={search}
					onChange={(e) => setSearch(e.target.value)}
					className="mb-5 w-full rounded-xl border bg-card px-4 py-3"
				/>
			)}
			{status === "paused" && counts.paused > 0 && (
				<p className="text-sm text-muted-foreground">
					停止した時点の通知予定です。再開するまで通知は届きません。
				</p>
			)}
			{featured && <Next item={featured} now={now} />}
			{!featured && !groups.length && (
				<div className="rounded-3xl border bg-card px-4 py-14 text-center text-sm text-muted-foreground">
					{search.trim() || status !== "active" ? (
						<Bell className="mx-auto mb-4" size={30} />
					) : (
						<Mascot pose={counts.done ? "success" : "default"} className="mx-auto mb-4 size-28" />
					)}
					{search.trim() ? "一致するリマインダーはありません。" : empty[status]}
				</div>
			)}
			<ReminderTimeline groups={groups} />
		</>
	);
}
