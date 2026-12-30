import { investigation } from "../application/improvements/reminder-investigation";
import { agendaDay, readCalendar, renderAgenda } from "../application/proactive/agenda";
import { type Lock, deliverBriefings } from "../application/proactive/deliver";
import { coveredByTask, linkPreparations } from "../application/proactive/preparations";
import { revisionFor, sameRevision } from "../application/proactive/revisions";
import { reactions, suggestionsEnabled } from "../domain/proactive/schedule";
import type { QuickReplies } from "../infrastructure/memory/quick-replies";
import { assetBriefing } from "./assets";

import {
	type Suggestion as AgentSuggestion,
	type Candidate,
	type Topic,
	candidates,
	chooseSuggestion,
	topicKey,
} from "../application/proactive/suggest";
import { type Preferences, type Slot, quiet, slots } from "../domain/proactive/schedule";
import { formatJst } from "../domain/reminders/recurrence";
import { createGeminiTextGenerator } from "../infrastructure/ai/gemini-text-generator";
import { createLinePushSender } from "../infrastructure/line/push-sender";
import { LineReplyError } from "../infrastructure/line/reply-sender";
import type { FamilyDeliveries } from "../infrastructure/memory/delivery-log";
import type { SessionConversationStore } from "../infrastructure/memory/session-conversation-store";
import { diagnostics } from "../infrastructure/observability/diagnostics";
import { briefingSettings } from "../infrastructure/persistence/d1/briefings";
import { createFamilyTasks } from "../infrastructure/persistence/d1/family-tasks";
import { checkCounts } from "../infrastructure/persistence/d1/public-checks";
import { createReminderRepository } from "../infrastructure/persistence/d1/reminders";
import type { Bindings } from "./create-app";
import { reminderReviews } from "./reminder-reviews";
import { sharedCalendar } from "./shared-calendar";

import { type WeatherAdvice, weatherScope } from "../domain/proactive/weather";
import { scheduleWeather, weatherFor } from "./weather";
type Suggestion = AgentSuggestion | WeatherAdvice;
export async function scheduleBriefings(env: Bindings, log: FamilyDeliveries, tick: number) {
	const groupId = env.LINE_ALLOWED_GROUP_ID?.trim();
	if (!groupId || !env.DB || !env.JOBS_QUEUE || !env.LINE_CHANNEL_ACCESS_TOKEN) return;
	log.prune(tick);
	const p = await briefingSettings(env.DB, groupId).load();
	if (slots(p, tick).some((s) => log.available(s, p, tick)))
		await env.JOBS_QUEUE.send({ type: "briefing", groupId, tick });
	await scheduleWeather(
		env.DB,
		env.JOBS_QUEUE,
		groupId,
		tick,
		p,
		(slot, at) => log.available(slot, p, at) && !log.recentSuggestion(at),
	);
}
type Context = {
	replies: QuickReplies;
	env: Bindings;
	db: D1Database;
	group: string;
	token: string;
	store: SessionConversationStore;
	log: FamilyDeliveries;
	tick: number;
};
async function fingerprint(key: string) {
	const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
	return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
}
async function reviewOptions(ctx: Context, p: Preferences, slot: Slot, now: number) {
	if (!p.conversations || quiet(p, now)) return { reviews: [] };
	const reviews = await reminderReviews(ctx.store, ctx.db, ctx.group, now);
	if (!reviews || reviews.length || slot.kind === "extra" || !ctx.env.GH_IMPROVEMENT_TOKEN?.trim())
		return { reviews: reviews ?? [] };
	const secretary = ctx.store.reviews.secretary(now);
	if (secretary)
		secretary.publicFailures = (await checkCounts(ctx.db, ctx.group, now))?.failureDays ?? 0;
	return {
		reviews,
		proposal: investigation(
			ctx.store.reviews.stats(now),
			(key) => ctx.log.disposition(key, now) === "new",
			secretary,
			ctx.store.reviews.areas(now),
		),
	};
}
type CalendarInput = Awaited<ReturnType<typeof readCalendar>> | undefined;
function noSelection(options: Candidate[], topics: Topic[], calendar: CalendarInput) {
	if (options.length) return "suppressed";
	if (calendar === null || calendar?.truncated) return "calendarMissing";
	return topics.length || calendar?.events.length ? "filtered" : "empty";
}
type Selection = {
	decision: import("../application/ports/briefings").Decision;
	choice?: Suggestion | undefined;
	linked?: boolean | undefined;
};
async function select(
	ctx: Context,
	p: Preferences,
	slot: Slot,
	calendar: CalendarInput,
): Promise<Selection> {
	const { env, store, log, tick } = ctx;
	const events = calendar?.truncated ? [] : (calendar?.events ?? []);
	if (!p.conversations && !p.preparation) return { decision: "disabled" };
	if (!env.AI || !env.AI_GATEWAY_ID) return { decision: "unavailable" };

	const { reviews, proposal } = await reviewOptions(ctx, p, slot, tick);
	const topics = p.conversations
		? [
				...reviews,
				...store.threads
					.openActions(tick)
					.filter((t) => !reviews.some((r) => r.source === t.source)),
			]
		: [];
	const linked = await linkPreparations(topics, events, p, slot, tick, {
		observe: (t, id, moment) => store.threads.observeAction(t, id, moment),
		recent: (thread, source) => store.threads.jobs.recentWork(thread, tick - 14 * 86400000, source),
		fingerprint,
	});
	for (const topic of linked.topics) {
		const revision = revisionFor(topic, store.threads.jobs.documents);
		if (revision) topic.revision = revision;
	}
	if (linked.topics.some((t) => !t.reminderAt)) {
		const { tasks } = await createFamilyTasks(ctx.db).load(ctx.group);
		linked.topics = linked.topics.filter((t) => !coveredByTask(t, tasks, tick));
	}
	const deferred = new Set<string>();
	const blocked = new Set<string>();
	const keys = new Map<string, string>();
	await Promise.all(
		linked.topics.map(async (topic) => {
			const key = topicKey(topic);
			const digest = await fingerprint(key);
			keys.set(key, digest);
			const status = log.disposition(digest, tick);
			if (status === "later") deferred.add(topic.source);
			if (status === "blocked") blocked.add(digest);
		}),
	);
	const options = candidates(p, slot, tick, linked.topics, linked.events, deferred);
	const hashed = await Promise.all(
		options.map(async (item) => ({
			...item,
			key: keys.get(item.key) ?? (await fingerprint(item.key)),
		})),
	);
	const remaining = hashed.filter(
		(i) =>
			(i.kind === "topic" ? !blocked.has(i.key) : log.eligible(i.key, tick)) &&
			log.allowed(subjectOf(i), tick) &&
			(i.kind !== "topic" || store.threads.jobs.topicAvailable(i.topic.thread, tick)),
	);
	const eligible = [
		...remaining.filter((i) => i.kind === "topic").slice(0, 8),
		...remaining.filter((i) => i.kind === "calendar").slice(0, 8),
		...(proposal ? [proposal] : []),
	];
	if (!eligible.length)
		return {
			decision: noSelection(options, topics, calendar),
			linked: linked.matched,
		};
	const selected = await chooseSuggestion(
		eligible,
		p,
		tick,
		createGeminiTextGenerator(env.AI, env.AI_GATEWAY_ID, diagnostics, 10000),
		!quiet(p, tick) &&
			(await assetBriefing(ctx.db, ctx.group)
				.enabled()
				.catch(() => false)),
	);
	return { ...selected, linked: linked.matched };
}
function relevant(ctx: Context, choice: Suggestion, reviewed: boolean) {
	const now = Date.now();
	if (ctx.log.recentSuggestion(now)) return false;
	if (!ctx.log.eligible(choice.key, now) || !ctx.log.allowed(subjectOf(choice), now)) return false;
	if (choice.kind === "weather") return reviewed && now < choice.until;
	if (choice.kind === "improvement") return reviewed;
	if (choice.kind === "calendar") return choice.start > formatJst(now);
	return reviewed && topicCurrent(ctx, choice.topic, now, reviewed);
}
function topicCurrent(ctx: Context, topic: Topic, now: number, reviewed: boolean) {
	if (
		topic.revision &&
		!sameRevision(topic.revision, revisionFor(topic, ctx.store.threads.jobs.documents))
	)
		return false;
	const prep = topic.preparation;
	if (
		prep &&
		(prep.start <= formatJst(now) ||
			(prep.work &&
				!ctx.store.threads.jobs
					.recentWork(topic.thread, now - 14 * 86400000, topic.source)
					.some((j) => j.id === prep.work && j.version === prep.workVersion)))
	)
		return false;
	if (topic.reminderAt) return reviewed && topic.reminderAt > now;
	return (
		ctx.store.threads.jobs.topicAvailable(topic.thread, now) &&
		ctx.store.threads
			.openActions(now)
			.some(
				(t) =>
					t.thread === topic.thread && t.version === topic.version && t.source === topic.source,
			)
	);
}
function briefingHistory(choice: Suggestion | undefined, agenda: string, slot: Slot) {
	if (choice?.kind === "topic" && choice.topic.preparation)
		return "共有予定に向けて、以前の相談の進み具合を確認しました。";
	if (choice && choice.kind !== "calendar") return choice.message;
	return agenda
		? `${agendaDay(slot)}の家族の予定・通知・タスクを案内しました。`
		: "共有予定の準備を提案しました。";
}
export function trackFailure(log: FamilyDeliveries, slot: Slot | undefined, error: unknown): never {
	if (
		slot &&
		error instanceof LineReplyError &&
		error.status >= 400 &&
		error.status < 500 &&
		![408, 409].includes(error.status)
	)
		log.rejected(slot);
	throw error;
}
async function send(
	ctx: Context,
	slot: Slot,
	agenda: string,
	choice: Suggestion | undefined,
	budget: string,
	selected: boolean,
) {
	const { token, store, group } = ctx;
	const buttons = selected
		? ctx.replies.issue(
				reactions
					.filter((r) => (choice && choice.kind !== "improvement") || r.value !== "later")
					.map((r) => ({
						label: r.label,
						choice: { kind: "briefing" as const, slot: slot.key, reaction: r.value },
					})),
				"family",
				Date.now(),
				86400000,
			)
		: undefined;
	const sender = createLinePushSender(token, fetch, diagnostics, async (id) => {
		ctx.replies.link(buttons, `push:${id}`);
		const history = briefingHistory(choice, agenda, slot);
		await store.appendAssistant(
			`push:${id}`,
			history,
			Date.now(),
			id,
			choice?.kind === "topic" ? choice.topic.thread : undefined,
			undefined,
			selected,
		);
		if (choice?.kind === "topic" && choice.topic.revision)
			store.threads.jobs.documents.linkPrompt(`push:${id}`, choice.topic.revision);
		if (choice?.kind === "improvement") store.reviews.confirmation(null, `push:${id}`, slot.key);
		if (choice?.kind === "topic" && choice.topic.reminderAt)
			store.reviews.confirmation(choice.topic.source, `push:${id}`, slot.key);
	});
	await sender.push(
		group,
		[agenda, choice?.message, choice?.budget && !agenda.includes(budget) ? budget : ""]
			.filter(Boolean)
			.join("\n\n"),
		`briefing:${group}:${slot.key}`,
		buttons,
	);
}
export function monthlyAssetNote(
	env: Bindings,
	slot: Slot,
	p: Preferences,
	tick: number,
	report = "",
) {
	const summary = report ? `\n\n${report}` : "";
	if (
		!p.assetReminder ||
		slot.kind !== "morning" ||
		!(slot.day.endsWith("-01") || (slot.day.endsWith("-25") && report)) ||
		quiet(p, tick)
	)
		return summary;
	if (!env.WEB_ACCESS_AUD || !env.WEB_ACCESS_TEAM || !env.WEB_ACCESS_EMAILS) return summary;
	const resource = env.MCP_RESOURCE;
	if (!resource || !/^https:\/\/[a-z0-9.-]+\/mcp$/.test(resource)) return summary;
	return `${summary || "\n\n資産画面で積み立てや先月の支出を振り返りませんか？"}\n${new URL(resource).origin}/app/?view=assets`;
}
async function currentReview(ctx: Context, slot: Slot, p: Preferences, choice?: Suggestion) {
	if (choice?.kind === "weather") {
		const current = await weatherFor(ctx.db, ctx.group, p, slot, Date.now()).catch(() => undefined);
		return (
			current?.key === choice.key &&
			current.issued === choice.issued &&
			current.message === choice.message
		);
	}
	if (choice?.kind === "improvement")
		return (await reviewOptions(ctx, p, slot, Date.now())).proposal?.key === choice.key;
	if (choice?.kind !== "topic") return false;
	if (!choice.topic.reminderAt) {
		const state = await createFamilyTasks(ctx.db).load(ctx.group);
		return !coveredByTask(choice.topic, state.tasks, Date.now());
	}
	const now = Date.now();
	if (quiet(p, now)) return false;
	const reviews = await reminderReviews(ctx.store, ctx.db, ctx.group, now);
	return !!reviews?.some(
		(t) =>
			t.source === choice.topic.source &&
			t.thread === choice.topic.thread &&
			t.version === choice.topic.version &&
			t.reminderAt === choice.topic.reminderAt,
	);
}
function subjectOf(item?: Candidate | WeatherAdvice) {
	if (item?.kind === "calendar" && item.occurrence) return { occurrence: item.occurrence };
	if (item?.kind !== "topic") return;
	const prep = item.topic.preparation;
	return {
		thread: item.topic.thread,
		...(prep ? { occurrence: prep.occurrence, changed: prep.changed, moment: prep.moment } : {}),
	};
}
async function needsReview(log: FamilyDeliveries, monday: string | undefined, tick: number) {
	if (!monday || monday.slice(8) <= "15") return false;
	const month = monday.slice(0, 7);
	return (
		!log.hadMorning(`${month}-15`) &&
		log.eligible(await fingerprint(`weekly/review/${month}`), tick)
	);
}
async function prepareFinance(ctx: Context, p: Preferences, slot: Slot, result: Selection) {
	const { db, env, group, tick, log } = ctx;
	const morning = slot.kind === "morning" && !quiet(p, tick);
	const day =
		morning && (/-(01|15)$/.test(slot.day) || (p.assetReminder && slot.day.endsWith("-25")))
			? slot.day
			: undefined;
	const fallback = !["failed", "unavailable", "selected", "calendarMissing"].includes(
		result.decision,
	);
	const monday = morning && fallback && new Date(slot.day).getUTCDay() === 1 ? slot.day : undefined;
	const catchUp = await needsReview(log, monday, tick);
	const source = assetBriefing(db, group);
	const read = () =>
		source
			.notes(day, !!result.choice?.budget, monday, catchUp)
			.catch((): Awaited<ReturnType<typeof source.notes>> => ({ report: "", budget: "" }));
	const notes = await read();
	const suggestion = notes.suggestion;
	const key = suggestion ? await fingerprint(`weekly/${suggestion.key}`) : undefined;
	function candidate(now: number) {
		if (!key || log.recentSuggestion(now) || !log.eligible(key, now)) return;
		if (suggestion?.key.startsWith("goal/") && log.reportedGoal(slot.day)) return;
		return key;
	}
	const selected = candidate(tick);
	const decision: Selection["decision"] = selected
		? "selected"
		: key
			? "suppressed"
			: result.decision;
	let confirmed = false;
	const permitted = () => confirmed && !quiet(p, Date.now());
	return {
		decision,
		budget: notes.budget,
		async confirm() {
			const fresh = await read();
			confirmed =
				fresh.revision === notes.revision &&
				fresh.report === notes.report &&
				fresh.budget === notes.budget &&
				fresh.suggestion?.key === suggestion?.key &&
				fresh.suggestion?.message === suggestion?.message;
		},
		allows: (item: Suggestion) => !item.budget || (permitted() && !!notes.budget),
		candidate: () => (permitted() && selected ? candidate(Date.now()) : undefined),
		suffix(selected: boolean) {
			if (!permitted()) return "";
			if (selected && suggestion) return `\n\n${suggestion.message}`;
			return monthlyAssetNote(env, slot, p, tick, notes.report);
		},
		reported: () => permitted() && notes.goalReported,
	};
}
async function selectAction(
	ctx: Context,
	p: Preferences,
	slot: Slot,
	calendar: CalendarInput,
): Promise<Selection> {
	if (!suggestionsEnabled(p)) return { decision: "disabled" };
	if (ctx.log.recentSuggestion(ctx.tick)) return { decision: "suppressed" };
	const weather = await weatherFor(ctx.db, ctx.group, p, slot, ctx.tick, true).catch(
		() => undefined,
	);
	const useful = weather && ctx.log.eligible(weather.key, ctx.tick);
	const result: Selection = await select(ctx, p, slot, calendar).catch(() => ({
		decision: "failed" as const,
	}));
	if (!useful && result.decision === "disabled" && weatherScope(p))
		return { decision: weather ? "suppressed" : "empty" };
	if (useful && !urgent(result.choice, ctx.tick))
		return { ...result, choice: weather, decision: "selected" };
	return result;
}
function urgent(choice: Suggestion | undefined, now: number) {
	const time =
		choice?.kind === "calendar"
			? choice.start
			: choice?.kind === "topic"
				? choice.topic.preparation?.start
				: undefined;
	if (time) return time <= formatJst(now + 2 * 3600000);
	return choice?.kind === "topic" && !!choice.topic.reminderAt;
}
async function prepare(ctx: Context, slot: Slot, p: Preferences) {
	const { env, db, group, tick } = ctx;
	const day = agendaDay(slot);
	const guards: (() => Promise<boolean>)[] = [];
	const source =
		slot.kind !== "extra" || p.preparation
			? sharedCalendar(env, group, "", (fn) => guards.push(fn), fingerprint)
			: undefined;
	let calendar = await readCalendar(source, day, slot.kind === "morning" && p.preparation);
	const result: Selection = await selectAction(
		ctx,
		p,
		slot,
		p.preparation && source ? calendar : undefined,
	).catch(() => ({ decision: "failed" as const }));
	let choice = result.choice;
	if (subjectOf(choice)?.occurrence) {
		const latest = await readCalendar(source, day, slot.kind === "morning" && p.preparation);
		if (JSON.stringify(latest) !== JSON.stringify(calendar)) {
			choice = undefined;
			calendar = latest;
		}
	}
	const finance = await prepareFinance(ctx, p, slot, result);
	const agenda = async () => {
		if (slot.kind === "extra") return "";
		const [notifications, tasks] = await Promise.all([
			createReminderRepository(db).active(group),
			createFamilyTasks(db).load(group),
		]);
		return renderAgenda(
			{ day, calendar, notifications, tasks: tasks.tasks, now: tick },
			slot.kind === "evening",
		);
	};
	const text = await agenda();
	let reviewed = false;
	return {
		subject: subjectOf(choice),
		decision: finance.decision,
		linked: result.linked,
		candidate: () =>
			choice
				? finance.allows(choice) && relevant(ctx, choice, reviewed)
					? choice.key
					: undefined
				: finance.candidate(),
		current: async () => {
			await finance.confirm();
			reviewed = await currentReview(ctx, slot, p, choice);
			return (
				(await agenda()) === text && (await Promise.all(guards.map((fn) => fn()))).every(Boolean)
			);
		},
		send: async (_key: string, selected: boolean) => {
			const reported = finance.reported();
			await send(
				ctx,
				slot,
				text + finance.suffix(selected),
				selected ? choice : undefined,
				finance.budget,
				selected,
			).catch((error) => trackFailure(ctx.log, slot, error));
			if (reported) ctx.log.markGoalReport(slot);
		},
	};
}
export async function runBriefings(
	env: Bindings,
	log: FamilyDeliveries,
	store: SessionConversationStore,
	replies: QuickReplies,
	locked: Lock,
	tick: number,
) {
	const { DB: db, LINE_CHANNEL_ACCESS_TOKEN: token } = env;
	const group = env.LINE_ALLOWED_GROUP_ID?.trim();
	if (!group || !db || !token) return;
	await deliverBriefings(tick, briefingSettings(db, group), log, locked, (slot, p) =>
		prepare({ replies, env, db, group, token, store, log, tick }, slot, p),
	);
}
export async function allowParticipation(env: Bindings, log: FamilyDeliveries, group: string) {
	if (!env.DB) return false;
	const p = await briefingSettings(env.DB, group).load();
	const now = Date.now();
	return p.conversations && log.available(inlineSlot(now), p, now);
}
export function inlineSlot(now: number): Slot {
	return { key: `chat/${crypto.randomUUID()}`, kind: "extra", day: formatJst(now).slice(0, 10) };
}
