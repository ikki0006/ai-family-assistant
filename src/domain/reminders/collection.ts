import { formatJst } from "../../core/jst";
import { type Period, covers } from "./period";

export interface CollectionRule {
	label: string;
	weekday: number;
	weeks?: number[];
}
export interface GarbageSchedule {
	pauses?: Period[];
	automatic?: boolean;
	validFrom: string;
	validThrough: string;
	rules: CollectionRule[];
	// A date overrides ALL normal rules. [] explicitly means no collection.
	overrides: Record<string, string[]>;
}

// The target is a JST calendar date represented by its UTC components.
export function collectionOn(schedule: GarbageSchedule, target: Date) {
	const date = target.toISOString().slice(0, 10);
	if (date < schedule.validFrom || date > schedule.validThrough) return null;
	const override = schedule.overrides[date];
	if (override !== undefined) return { labels: [...new Set(override)] };
	if (schedule.pauses?.some((p) => covers(p, date))) return { labels: [] };
	const week = Math.ceil(target.getUTCDate() / 7);
	const labels = schedule.rules
		.filter(
			(rule) => rule.weekday === target.getUTCDay() && (!rule.weeks || rule.weeks.includes(week)),
		)
		.map((rule) => rule.label);
	return { labels: [...new Set(labels)] };
}

export function collectionDays(schedule: GarbageSchedule, now: number) {
	const today = formatJst(now).slice(0, 10);
	const start = Date.parse(today);
	const days = [];
	for (let i = 0; i < 14; i++) {
		const target = new Date(start + i * 86_400_000);
		const entry = collectionOn(schedule, target);
		const date = target.toISOString().slice(0, 10);
		if (entry && (entry.labels.length || schedule.overrides[date])) {
			days.push({ date, ...entry });
		}
	}
	return { today, days };
}
