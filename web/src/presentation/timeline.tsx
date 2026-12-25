import { CalendarClock } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { type Reminder, type calendar, clock, startText } from "../domain/reminder";

export function useNow() {
	const [now, setNow] = useState(Date.now);
	useEffect(() => {
		const id = setInterval(() => setNow(Date.now()), 30000);
		return () => clearInterval(id);
	}, []);
	return now;
}

type Group<T> = { day: ReturnType<typeof calendar>; rows: T[] };

// The read API omits IDs. Distinguish duplicate entries without keying by list position.
function keyedRows<T extends { title: string; recurrence: string }>(
	rows: T[],
	at: (row: T) => number,
) {
	const seen = new Map<string, number>();
	return rows.map((row) => {
		const timestamp = at(row);
		const base = JSON.stringify([timestamp, row.title, row.recurrence]);
		const occurrence = seen.get(base) ?? 0;
		seen.set(base, occurrence + 1);
		return { row, timestamp, key: `${base}:${occurrence}` };
	});
}

export function Timeline<T extends { title: string; recurrence: string }>({
	groups,
	at,
	children,
	nested = false,
}: {
	groups: Group<T>[];
	at: (row: T) => number;
	children: (row: T) => ReactNode;
	nested?: boolean;
}) {
	const Heading = nested ? "h3" : "h2";
	return groups.map(({ day, rows }) => (
		<section key={day.key} className="mt-5 first:mt-0">
			<Heading className="mb-1 flex items-center gap-2 font-bold">
				{day.label && (
					<span className="rounded-lg bg-secondary px-2 py-1 text-sm text-primary">
						{day.label}
					</span>
				)}
				<time dateTime={day.key}>{day.date}</time>
				<span aria-hidden="true" className="ml-1 h-px flex-1 bg-border" />
			</Heading>
			<ol>
				{keyedRows(rows, at).map(({ row, timestamp, key }) => {
					return (
						<li
							key={key}
							className="relative pl-7 before:absolute before:inset-y-0 before:left-2 before:w-px before:bg-border first:before:top-2 last:before:bottom-2"
						>
							<span
								aria-hidden="true"
								className="absolute top-[23px] left-[3.5px] size-2.5 rounded-full bg-primary ring-4 ring-secondary"
							/>
							<div className="pt-3.5 pb-3">
								<time
									dateTime={new Date(timestamp).toISOString()}
									className="block text-lg font-bold leading-7 tabular-nums text-primary"
								>
									{clock(timestamp)}
								</time>
								{children(row)}
							</div>
						</li>
					);
				})}
			</ol>
		</section>
	));
}

export function ReminderTimeline({
	groups,
	nested = false,
}: { groups: Group<Reminder>[]; nested?: boolean }) {
	return (
		<Timeline groups={groups} at={(item) => item.notificationAt} nested={nested}>
			{(item) => (
				<>
					<p className="font-semibold leading-relaxed">{item.title}</p>
					<div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground sm:text-sm">
						<span>{item.recurrence}</span>
						{item.eventAt !== null && (
							<span className="inline-flex items-center gap-1">
								<CalendarClock size={14} />
								{startText(item)}
							</span>
						)}
					</div>
				</>
			)}
		</Timeline>
	);
}
