import { investigation } from "../application/improvements/investigation";
import {
	type DaySource,
	agendaDay,
	includeCollections,
	readCalendar,
	renderAgenda,
} from "../application/proactive/agenda";
import { type Lock, deliverBriefings } from "../application/proactive/deliver";
import { coveredByTask, linkPreparations } from "../application/proactive/preparations";
import {
	type Selection,
	type Suggestion,
	overlap,
	rainWindow,
	shortlist,
	urgent,
	withRain,
} from "../application/proactive/priority";
import { changedChecklists, revisionFor, sameRevision } from "../application/proactive/revisions";
import { pendingCollections } from "../application/reminder/garbage-reminder";
import { reactions, suggestionsEnabled } from "../domain/proactive/schedule";
import type { QuickReplies } from "../infrastructure/memory/quick-replies";
import { createReminderLedger } from "../infrastructure/persistence/d1/garbage-schedule";
import { recentAutomaticIssues } from "../infrastructure/persistence/d1/improvement-repository";
import { createLongTermMemory } from "../infrastructure/persistence/d1/long-term-memory";
import { rules } from "../infrastructure/persistence/d1/memory-rules";
import { fingerprint } from "../infrastructure/privacy/fingerprint";
import { prepareFinance } from "./asset-briefing";
import { assetBriefing } from "./assets";
import { collectionStore } from "./collection-check";
import { canOffer, offerJob } from "./suggest-job";

import {
	type Candidate,
	type Topic,
	candidates,
	chooseSuggestion,
	topicKey,
	topicPreferences,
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
import { assessWeather, scheduleWeather, weatherFor } from "./weather";

export async function scheduleBriefings(env: Bindings, log: FamilyDeliveries, tick: number) {
	const groupId = env.LINE_ALLOWED_GROUP_ID?.trim();
	if (!groupId || !env.DB || !env.JOBS_QUEUE || !env.LINE_CHANNEL_ACCESS_TOKEN) return;
	log.prune(tick);
	const p = await briefingSettings(env.DB, groupId).load();
	const slot = slots(p, tick).find((s) => log.available(s, p, tick));
	if (slot && slot.kind !== "extra") await env.JOBS_QUEUE.send({ type: "briefing", groupId, tick });
	const after = await scheduleWeather(
		env.DB,
		env.JOBS_QUEUE,
		groupId,
		tick,
		p,
		(slot, at) => log.available(slot, p, at) && !log.recentSuggestion(at),
		slot?.kind === "extra",
	);
	if (slot?.kind === "extra" && !after)
		await env.JOBS_QUEUE.send({ type: "briefing", groupId, tick });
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
async function reviewOptions(ctx: Context, p: Preferences, slot: Slot, now: number) {
	if (!p.conversations || quiet(p, now)) return { reviews: [] };
	const reviews = await reminderReviews(ctx.store, ctx.db, ctx.group, now);
	if (!reviews || reviews.length || slot.kind === "extra" || !ctx.env.GH_IMPROVEMENT_TOKEN?.trim())
		return { reviews: reviews ?? [] };
	const recent =
		p.autoImprove && ctx.env.CF_VERSION_METADATA?.id
			? await recentAutomaticIssues(ctx.db, ctx.group, ctx.env.CF_VERSION_METADATA?.id)
			: undefined;
	const secretary = ctx.store.reviews.secretary(now);
	if (secretary)
		secretary.publicFailures = (await checkCounts(ctx.db, ctx.group, now))?.failureDays ?? 0;
	return {
		reviews,
		proposal: investigation(
			ctx.store.reviews.stats(now),
			(key) => !recent?.has(key) && ctx.log.disposition(key, now) === "new",
			secretary,
			ctx.store.reviews.areas(now, true),
			ctx.log.stats(now).rejectionDays,
		),
	};
}
type CalendarInput = Awaited<ReturnType<typeof readCalendar>> | undefined;
function noSelection(options: Candidate[], topics: Topic[], calendar: CalendarInput) {
	if (options.length) return "suppressed";
	if (calendar === null || calendar?.truncated) return "calendarMissing";
	return topics.length || calendar?.events.length ? "filtered" : "empty";
}
async function select(
	ctx: Context,
	p: Preferences,
	slot: Slot,
	calendar: CalendarInput,
	advice: WeatherAdvice | undefined,
): Promise<Selection> {
	const { store, log, tick } = ctx;
	const events = calendar?.truncated ? [] : (calendar?.events ?? []);
	if (!p.conversations && !p.preparation) return { decision: "disabled" };

	const { reviews, proposal } = await reviewOptions(ctx, p, slot, tick);
	const topics = p.conversations
		? [
				...reviews,
				...store.threads
					.openActions(tick)
					.filter((t) => !reviews.some((r) => r.source === t.source)),
			]
		: [];
	const change = rainWindow(advice?.rainAt, advice?.rainUntil);
	const linked = await linkPreparations(
		topics,
		events,
		p,
		slot,
		tick,
		{
			observe: (t, id, moment) => store.threads.observeAction(t, id, moment),
			recent: (thread, source) =>
				store.threads.jobs.recentWork(thread, tick - 14 * 86400000, source),
			fingerprint,
		},
		change,
	);
	for (const topic of linked.topics) {
		const revision = revisionFor(topic, store.threads.jobs.documents);
		if (revision) topic.revision = revision;
	}
	if (linked.topics.some((t) => !t.reminderAt && !t.revisionTitle)) {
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
	const options = candidates(p, slot, tick, linked.topics, linked.events, deferred, change);
	if (p.conversations && p.preparation && slot.kind !== "extra" && !quiet(p, tick))
		options.push(...changedChecklists(store.threads.jobs.documents.recentEditions(tick)));
	const hashed = await Promise.all(
		options.map(async (item) => ({
			...item,
			key:
				item.kind === "calendar" && item.occurrence
					? await fingerprint(`${item.occurrence}:${item.start}`)
					: (keys.get(item.key) ?? (await fingerprint(item.key))),
		})),
	);
	const allowed = (i: Candidate) => {
		const changed = !!overlap(i, advice?.rainAt, advice?.rainUntil);
		if (!changed && (i.kind === "topic" ? blocked.has(i.key) : !log.eligible(i.key, tick)))
			return false;
		return log.allowed(subjectOf(i, changed), tick);
	};
	const remaining = hashed.filter(
		(i) =>
			allowed(i) &&
			!(
				slot.kind !== "extra" &&
				p.level !== "quiet" &&
				p.limit > 0 &&
				i.kind === "topic" &&
				canOffer(store, i.topic, tick)
			) &&
			(i.kind !== "topic" || store.threads.jobs.topicAvailable(i.topic.thread, tick)),
	);
	const eligible = shortlist(
		proposal ? [...remaining, proposal] : remaining,
		tick,
		!!advice,
		advice?.rainAt,
		advice?.rainUntil,
	);
	if (!eligible.length)
		return {
			decision: noSelection(options, topics, calendar),
			linked: linked.matched,
		};
	const choice = singleChange(eligible, advice);
	if (choice) return { choice, decision: "selected", linked: linked.matched };
	const selected = await pick(ctx, p, eligible, slot.kind === "extra" && !advice);
	return { ...selected, linked: linked.matched };
}
// A single verified change already determines the action. Keep selection for competing options.
function singleChange(eligible: Candidate[], advice?: WeatherAdvice) {
	if (eligible.length !== 1) return;
	const [only] = eligible;
	if (only?.kind === "revision") return { ...only, message: only.summary };
	if (only?.kind === "calendar" && overlap(only, advice?.rainAt, advice?.rainUntil))
		return { ...only, message: "" };
}
async function pick(
	ctx: Context,
	p: Preferences,
	eligible: Candidate[],
	allowJobs: boolean,
): Promise<Selection> {
	const { tick, store, env } = ctx;
	if (!env.AI || !env.AI_GATEWAY_ID) return { decision: "unavailable" };
	if (allowJobs)
		for (const item of eligible)
			if (item.kind === "topic" && canOffer(store, item.topic, tick)) item.canPlan = true;
	const facts = eligible.some((i) => i.kind === "topic") ? await preferenceFacts(ctx) : [];
	const selected = await chooseSuggestion(
		eligible,
		p,
		tick,
		createGeminiTextGenerator(env.AI, env.AI_GATEWAY_ID, diagnostics, 10000),
		!quiet(p, tick) &&
			(await assetBriefing(ctx.db, ctx.group)
				.enabled()
				.catch(() => false)),
		facts,
	);
	const item = selected.choice;
	if (item?.kind === "topic" && item.job) {
		const offer = await offerJob(store, env, item.topic);
		return offer
			? { decision: "selected", choice: { ...item, ...offer } }
			: { decision: "declined" };
	}
	return selected;
}
function relevant(ctx: Context, choice: Suggestion, reviewed: boolean) {
	const now = Date.now();
	if (ctx.log.recentSuggestion(now)) return false;
	const changed = choice.kind !== "weather" && !!choice.weather;
	if (
		(!changed && !ctx.log.eligible(choice.key, now)) ||
		!ctx.log.allowed(subjectOf(choice, changed), now)
	)
		return false;
	if (choice.kind === "weather") return reviewed && now < choice.until;
	if (
		choice.weather &&
		(!reviewed || now >= choice.weather.until || !ctx.log.eligible(choice.weather.key, now))
	)
		return false;
	if (choice.kind === "calendar") return choice.start > formatJst(now);
	if (choice.kind !== "topic") return reviewed;
	return (
		reviewed &&
		topicCurrent(ctx, choice.topic, now) &&
		(!choice.job || (choice.options !== undefined && canOffer(ctx.store, choice.topic, now)))
	);
}
function topicCurrent(ctx: Context, topic: Topic, now: number) {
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
	if (topic.reminderAt) return topic.reminderAt > now;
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
export function trackFailure(log: FamilyDeliveries, slot: Slot | undefined, error: unknown): never {
	if (slot && rejected(error)) log.rejected(slot, error.status === 401 || error.status === 403);
	throw error;
}
function rejected(error: unknown): error is LineReplyError {
	return (
		error instanceof LineReplyError &&
		error.status >= 400 &&
		error.status < 500 &&
		![408, 409].includes(error.status)
	);
}
async function send(
	ctx: Context,
	slot: Slot,
	agenda: string,
	choice: Suggestion | undefined,
	budget: string,
	selected: boolean,
	notice: { day: string; sources: DaySource[] },
) {
	const { token, store, group } = ctx;
	const offer = choice?.kind === "topic" && choice.options;
	if (offer && selected) store.threads.jobs.suggested(choice.topic.thread, Date.now());
	const buttons =
		selected && offer
			? ctx.replies.issue(offer, "family", Date.now())
			: selected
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
	const sender = createLinePushSender(token, fetch, diagnostics, async (id, text) => {
		ctx.replies.link(buttons, `push:${id}`);
		await store.appendAssistant(
			`push:${id}`,
			text,
			Date.now(),
			id,
			subjectOf(choice)?.thread,
			undefined,
			selected,
		);
		store.threads.linkNotice(id, notice.day, notice.sources);
		const revision =
			choice?.kind === "revision"
				? choice.ref
				: choice?.kind === "topic"
					? choice.topic.revision
					: undefined;
		if (revision) store.threads.jobs.documents.linkPrompt(`push:${id}`, revision);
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
async function preferenceFacts(ctx: Context) {
	if (ctx.store.pendingMemoryDeletions().length) return [];
	return createLongTermMemory(ctx.db)
		.list(ctx.group, Date.now())
		.catch(() => []);
}
async function preferencesCurrent(ctx: Context, item: Exclude<Suggestion, { kind: "weather" }>) {
	if (!item.preferenceIds) return true;
	const current = topicPreferences(item, await preferenceFacts(ctx), Date.now()).map(
		(f) => `${f.id}/${f.updatedAt}`,
	);
	return JSON.stringify(current) === JSON.stringify(item.preferenceIds);
}
async function currentReview(ctx: Context, slot: Slot, p: Preferences, choice?: Suggestion) {
	if (choice?.kind === "revision")
		return changedChecklists(ctx.store.threads.jobs.documents.recentEditions(Date.now())).some(
			(c) =>
				c.kind === "revision" &&
				c.thread === choice.thread &&
				sameRevision(c.ref, choice.ref) &&
				c.summary === choice.summary,
		);
	if (choice?.kind === "calendar") return true;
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
	if (choice?.kind !== "topic" || !(await preferencesCurrent(ctx, choice))) return false;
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
function subjectOf(item?: Candidate | WeatherAdvice, newAction = false) {
	if (item?.kind === "revision") return { thread: item.thread, changed: true };
	if (item?.kind === "calendar" && item.occurrence)
		return { occurrence: item.occurrence, moment: item.key, newAction };
	if (item?.kind !== "topic") return;
	const prep = item.topic.preparation;
	return {
		thread: item.topic.thread,
		newAction,
		...(prep ? { occurrence: prep.occurrence, changed: prep.changed, moment: prep.moment } : {}),
	};
}
async function selectAction(
	ctx: Context,
	p: Preferences,
	slot: Slot,
	calendar: CalendarInput,
): Promise<Selection> {
	if (!suggestionsEnabled(p)) return { decision: "disabled" };
	if (ctx.log.recentSuggestion(ctx.tick))
		return {
			decision: "suppressed",
			...(weatherScope(p) ? { trace: { revision: null, reason: "limited" } } : {}),
		};
	const { advice: weather, trace } = await assessWeather(
		ctx.db,
		ctx.group,
		p,
		slot,
		Date.now(),
		true,
	).catch(() => ({ trace: { revision: null, reason: "failed" as const }, advice: undefined }));
	const useful = weather && ctx.log.eligible(weather.key, ctx.tick);
	const result: Selection = await select(
		ctx,
		p,
		slot,
		calendar,
		useful ? weather : undefined,
	).catch(() => ({
		decision: "failed" as const,
	}));
	return chooseWeather(result, p, trace, weather, !!useful, ctx.tick);
}
function includedWeather(choice: Suggestion) {
	return choice.kind === "weather" ? choice : choice.weather;
}
function chooseWeather(
	result: Selection,
	p: Preferences,
	trace: Selection["trace"],
	weather: WeatherAdvice | undefined,
	useful: boolean,
	now: number,
): Selection {
	result.trace = trace;
	if (!weather || !useful) {
		if (weather && trace) trace.reason = "duplicate";
		if (result.decision === "disabled" && weatherScope(p))
			result.decision = weather ? "suppressed" : "empty";
		return result;
	}
	const picked = result.choice && withRain(result.choice, weather);
	result.choice = prefer(picked, weather, now);
	result.decision = "selected";
	if (trace) trace.reason = includedWeather(result.choice) ? "selected" : "priority";
	return result;
}
function prefer(picked: Suggestion | undefined, weather: WeatherAdvice, now: number) {
	if (!picked || picked.kind === "weather") return weather;
	return picked.weather || urgent(picked, now) ? picked : weather;
}
async function revalidate(
	ctx: Context,
	slot: Slot,
	p: Preferences,
	item: Suggestion | undefined,
	trace: Selection["trace"],
) {
	if (!item || item.kind === "weather" || !item.weather) return item;
	if (!(await currentReview(ctx, slot, p, item.weather))) {
		if (trace) trace.reason = "stale";
		const { weather, original, ...plain } = item;
		if (!original) return;
		return { ...plain, message: original };
	}
	if (!(await currentReview(ctx, slot, p, item))) return item.weather;
	return item;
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
			choice = choice && includedWeather(choice);
			calendar = latest;
		}
	}
	const finance = await prepareFinance(ctx, p, slot, result);
	const ledger = createReminderLedger(db);
	const agenda = async () => {
		const sources: DaySource[] = [];
		if (slot.kind === "extra") return { text: "", collections: [], sources };
		const [notifications, tasks, periods, collections] = await Promise.all([
			createReminderRepository(db).active(group),
			createFamilyTasks(db).load(group),
			rules(db, group, "pause", tick),
			pendingCollections(
				collectionStore(db, group, day),
				ledger,
				group,
				day,
				slot.kind === "evening",
			).catch(() => []),
		]);
		const text = renderAgenda(
			{ day, calendar, notifications, periods, tasks: tasks.tasks, now: tick },
			slot.kind === "evening",
			sources,
		);
		return { text, collections, sources };
	};
	let prepared = await agenda();
	async function validateAgenda() {
		const current = await agenda();
		if (current.text !== prepared.text) return false;
		prepared = current;
		return true;
	}
	let reviewed = false;
	return {
		trace: result.trace,
		get subject() {
			return subjectOf(choice, choice?.kind !== "weather" && !!choice?.weather);
		},
		decision: finance.decision,
		linked: result.linked,
		candidate: () =>
			choice
				? finance.allows(choice) && relevant(ctx, choice, reviewed)
					? (includedWeather(choice)?.key ?? choice.key)
					: undefined
				: finance.candidate(),
		current: async () => {
			await finance.confirm();
			const combined = choice && choice.kind !== "weather" && choice.weather;
			choice = await revalidate(ctx, slot, p, choice, result.trace);
			reviewed =
				(combined && choice?.kind === "weather") || (await currentReview(ctx, slot, p, choice));
			return (
				(await validateAgenda()) && (await Promise.all(guards.map((fn) => fn()))).every(Boolean)
			);
		},
		send: async (_key: string, selected: boolean) => {
			const reported = finance.reported();
			// The slot is already reserved. Keep the cross-slot notice suppressed even for uncertain sends.
			const notes: Awaited<ReturnType<typeof pendingCollections>> = [];
			for (const note of prepared.collections) {
				if (await ledger.markSent(note.key, tick).catch(() => false)) notes.push(note);
			}
			await send(
				ctx,
				slot,
				includeCollections(prepared.text, notes) + finance.suffix(selected),
				selected ? choice : undefined,
				finance.budget,
				selected,
				{
					day,
					sources: notes.length ? [...prepared.sources, "get_garbage_schedule"] : prepared.sources,
				},
			).catch(async (error) => {
				if (rejected(error))
					for (const note of notes) await ledger.release(note.key, tick).catch(() => undefined);
				return trackFailure(ctx.log, slot, error);
			});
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
