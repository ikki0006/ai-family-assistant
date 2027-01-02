import { originalCandidates, resolveContext } from "../application/context/resolve-context";
import { linkedAnswers, precedingExchange } from "../application/conversation/continuation";
import type { ConversationSnapshot } from "../application/conversation/conversation";
import { acceptedRequest } from "../application/decisions/route-conversation";
import type { RoutingInput } from "../application/decisions/route-conversation";
import { type TurnDecision, routeConversation } from "../application/decisions/route-conversation";
import { period } from "../domain/threads/period";

import type { GenerationJob } from "../application/ports/generation-queue";
import { createDecisionEngine } from "../infrastructure/ai/gemini-decisions";
import { createGeminiTextGenerator } from "../infrastructure/ai/gemini-text-generator";
import type { SessionConversationStore } from "../infrastructure/memory/session-conversation-store";
import type { ConversationLog } from "../infrastructure/observability/diagnostics";

import type { Bindings } from "./create-app";

import { isBareUrl, messageUrls } from "../application/conversation/message-url";
function previousLink(input: RoutingInput, route: TurnDecision) {
	if (route.intent !== "read_link") return;
	const [prior, latest] = input.recent.slice(-2);
	if (
		!latest ||
		!prior ||
		prior.role !== "user" ||
		prior.speaker === "unknown" ||
		prior.speaker !== latest.speaker ||
		input.quotedThread ||
		input.pending
	)
		return;
	const age = latest.occurredAt - prior.occurredAt;
	if (age >= 0 && isBareUrl(prior.text) && !messageUrls(latest.text).length) return prior.text;
}
function linkRequest(
	input: RoutingInput,
	route: TurnDecision,
	latest: RoutingInput["recent"][number],
) {
	const link = previousLink(input, route);
	return link ? { ...latest, text: [latest.text, link].join("\n") } : latest;
}
export type AcceptedTurn = NonNullable<Awaited<ReturnType<typeof acceptTurn>>>;

type DecisionRoute = TurnDecision & { unavailable?: boolean; offered?: string[] };
function independent(route: DecisionRoute) {
	return !route.answered && !route.continued && route.mode !== "observe";
}
async function decide(
	env: Bindings,
	store: SessionConversationStore,
	input: RoutingInput,
	log: ConversationLog,
	before: number,
	snapshot: ConversationSnapshot,
): Promise<DecisionRoute> {
	const { AI, AI_GATEWAY_ID } = env;
	// Even the first explicit request needs intent routing when there is no thread to match.

	const limited = () => {
		if (!input.passive || store.threads.reserveScan(Date.now())) return false;
		log.at("自動判定の回数制限");
		return true;
	};
	log.at("AI接続設定");
	if (!AI || !AI_GATEWAY_ID || (!input.pending && limited()))
		return { mode: "observe", unavailable: true };
	log.at("Decisions・宛先と意図の判定");
	const engine = createDecisionEngine(AI, AI_GATEWAY_ID, log);
	const initial = await routeConversation(input, engine);
	// A pending question has its own bounded scan budget. Charge ordinary turns only once identified.
	if (input.pending && independent(initial) && limited()) return unavailable(initial);
	if (!initial.lookup || initial.mode === "observe") return initial;
	log.at("履歴の検索語生成");
	const offered = new Set(input.candidates.map((t) => t.id));
	const result = await resolveContext(
		input,
		initial,
		engine.topics,
		createGeminiTextGenerator(AI, AI_GATEWAY_ID, log, 8000),
		async (query) => {
			log.at("履歴の検索");
			const rows = await store.originals({ query, limit: 10 }, before);
			const meta = store.meta();
			if (meta.epoch !== snapshot.epoch || meta.revision !== snapshot.revision)
				throw Error("Stale context");
			log.at("履歴・参照先の選択");
			return originalCandidates(rows, (id) => store.threads.anchor(id) ?? crypto.randomUUID());
		},
		(topics) => {
			for (const topic of topics) offered.add(topic.id);
		},
	).catch(() => {
		log.failure("conversation_decision_failed");
		return undefined;
	});
	if (!result) return unavailable(initial);
	log.context(result.rounds, !!result.thread);
	return { ...result, lookup: true, offered: [...offered] };
}
function unavailable({ external, settingsSource }: TurnDecision): DecisionRoute {
	return {
		mode: "observe",
		unavailable: true,
		...(external ? { external } : {}),
		...(settingsSource ? { settingsSource } : {}),
	};
}
function needsApproval(route: TurnDecision) {
	return route.mode === "suggest" || !!route.approval || !!route.lookup || !!route.originals;
}
function combine(
	history: ConversationSnapshot["messages"],
	route: TurnDecision,
	latest: ConversationSnapshot["messages"][number],
) {
	if (route.separate) return [latest];
	const selected = new Map((route.originals ?? []).map((m) => [m.id, m]));
	return [
		...history.filter((m) => m.id !== latest.id && !selected.has(m.id)),
		...selected.values(),
		latest,
	];
}

function quotedContext(
	store: SessionConversationStore,
	lineId: string | undefined,
	quotedThread: string | undefined,
	question?: { text: string; improvement: number },
) {
	if (!lineId) return quotedThread ? { quotedThread } : {};
	if (quotedThread && question?.improvement)
		return {
			quotedThread,
			pending: { text: question.text, improvement: true, thread: quotedThread },
		};
	const investigation = !!store.reviews.investigationKey(lineId, Date.now());
	const quotedBot = investigation ? undefined : store.outgoing(lineId, Date.now());
	return {
		...(quotedThread ? { quotedThread } : {}),
		...(quotedThread && store.threads.noticeTargets(quotedThread, lineId, Date.now()).length
			? { previous: quotedThread }
			: {}),
		investigation,
		...(quotedBot ? { quotedBot } : {}),
	};
}
function recentPush(snapshot: ConversationSnapshot) {
	const prior = snapshot.messages.at(-2);
	const latest = snapshot.messages.at(-1);
	if (!latest || !prior?.id.startsWith("push:") || prior.role !== "assistant") return;
	const elapsed = latest.occurredAt - prior.occurredAt;
	if (elapsed >= 0) return prior.id;
}
function previousNotice(store: SessionConversationStore, snapshot: ConversationSnapshot) {
	const id = recentPush(snapshot);
	const thread = store.threads.anchor(id);
	if (id && thread && store.threads.noticeTargets(thread, id, Date.now()).length) return thread;
}
function sameQuestion(store: SessionConversationStore, job: GenerationJob, reply?: string) {
	return !!(reply && job.followupId && store.threads.questionFor(reply) === job.followupId);
}
// Only a contiguous exchange can carry the recipient hint of a still-open
// question. Neither the question itself nor consent transfers to later replies.
function explainedQuestion(
	store: SessionConversationStore,
	snapshot: ConversationSnapshot,
	job: GenerationJob,
	thread: string,
	reply: string | undefined,
) {
	if (!job.followupId) return false;
	return linkedAnswers(
		snapshot.messages,
		reply,
		(user, answer) => store.threads.replyThread(user, answer) === thread,
	).some((answer) => answer.id !== reply && sameQuestion(store, job, answer.id));
}
function previousTarget(
	store: SessionConversationStore,
	snapshot: ConversationSnapshot,
	job: GenerationJob,
) {
	const pair = precedingExchange(snapshot.messages);
	const related = pair && store.threads.replyThread(pair.user.id, pair.reply.id);
	const priorMonthly = !!(related && store.reviews.hasMonthly(related, pair.latest.occurredAt));
	const targets = related && pair ? store.reviews.targets(related, pair.reply.id) : [];
	const previousSource = targets.length === 1 ? targets[0]?.kind : undefined;
	const previous = ((job.passive || targets.length) && related) || previousNotice(store, snapshot);
	return { pair, previous, priorMonthly, previousSource, topicHint: related };
}
function references(
	store: SessionConversationStore,
	job: GenerationJob,
	snapshot: ConversationSnapshot,
	question?: { text: string; improvement: number },
) {
	const button = snapshot.messages.at(-1)?.id.startsWith("postback:");
	if (job.quotedMessageId || button) {
		const quotedThread = store.threads.anchor(job.quotedMessageId, job.followupId);
		return quotedContext(store, button ? undefined : job.quotedMessageId, quotedThread, question);
	}
	const { pair, previous, priorMonthly, previousSource, topicHint } = previousTarget(
		store,
		snapshot,
		job,
	);
	const thread = question && store.threads.anchor(undefined, job.followupId);
	if (question && !thread) return;
	const latest = sameQuestion(store, job, pair?.reply.id);
	const target =
		!!thread &&
		latest &&
		!!pair &&
		store.reviews.resume(thread, pair.latest.occurredAt, pair.reply.id)?.purpose === "target";
	const prior = target ? thread : previous;
	return {
		...(prior ? { previous: prior, priorMonthly } : {}),
		...(previousSource ? { previousSource } : {}),
		...(topicHint && !prior ? { topicHint } : {}),
		...(thread && question
			? {
					pending: {
						text: question.text,
						improvement: !!question.improvement,
						thread,
						latest,
						target,
						explained: explainedQuestion(store, snapshot, job, thread, pair?.reply.id),
					},
				}
			: {}),
	};
}
function routedJob(job: GenerationJob, input: RoutingInput, route: DecisionRoute): GenerationJob {
	const { followupId, quotedMessageId, ...base } = job;
	const quoted = !route.separate && (!input.previous || route.continued);
	const bound = quoted && quotedMessageId ? { ...base, quotedMessageId } : base;
	if (route.answered && followupId) return { ...bound, passive: false, followupId };
	return input.pending || route.separate ? bound : job;
}
// A resend after a delivered 429 can only earn a receipt, never authorize a tool.
function acknowledgeResend(
	store: SessionConversationStore,
	input: RoutingInput,
	route: DecisionRoute,
	log: ConversationLog,
): DecisionRoute {
	if (route.mode !== "observe" || input.pending || input.hasQuote || !input.previous) return route;
	const pair = precedingExchange(input.recent);
	if (
		!pair ||
		// This is a short-lived delivery acknowledgement, never a topic selection rule.
		pair.latest.occurredAt - pair.reply.occurredAt > 5 * 60000 ||
		pair.user.text !== pair.latest.text ||
		pair.user.id === pair.latest.id ||
		!store.reviews.answeredWithLimit(pair.user.id)
	)
		return route;
	return {
		mode: "respond",
		thread: input.previous,
		approval: true,
		unavailable: true,
		clarification: log.notice(
			"再送は届いています。まだ回答できていません。1分ほど待って、私をメンションしてもう一度お試しください。",
			route.unavailable ? undefined : "再送の確認",
		),
	};
}

export async function acceptTurn(
	env: Bindings,
	store: SessionConversationStore,
	job: GenerationJob,
	snapshot: ConversationSnapshot,
	locked: <T>(fn: () => Promise<T>) => Promise<T>,
	log: ConversationLog,
	photos: { id: string; at: number }[] = [],
	question?: { text: string; improvement: number },
	replies?: import("../infrastructure/memory/quick-replies").QuickReplies,
) {
	const latest = snapshot.messages.at(-1);
	if (!latest) return;
	const passive = job.passive === true;
	const threads = store.threads;
	const input = await locked(async (): Promise<RoutingInput | undefined> => {
		const meta = store.meta();
		if (meta.revision !== snapshot.revision || meta.epoch !== snapshot.epoch) return;

		const refs: Partial<RoutingInput> | undefined = references(store, job, snapshot, question);
		if (!refs) return;
		const quotedThread = refs.quotedThread;
		const ranked = quotedThread
			? []
			: await store.threadCandidates(
					latest.occurredAt,
					latest.text,
					snapshot.messages.slice(0, -1).map((m) => m.id),
					refs.pending?.thread ?? refs.previous ?? refs.topicHint,
				);
		const unassigned = snapshot.messages
			.slice(0, -1)
			.reverse()
			.filter((m) => !threads.anchor(m.id))
			.slice(0, 3);
		const rankedTopics = ranked.filter((t) => t.score > 0);
		const all = [
			...rankedTopics,
			...originalCandidates(unassigned, () => crypto.randomUUID()),
			...ranked.slice(rankedTopics.length),
		];
		const candidates = all.slice(0, 8);
		return {
			passive,
			photos,
			recent: snapshot.messages,
			moreCandidates: all.length > 8,
			declinable:
				question || refs.investigation || latest.speaker === "unknown"
					? undefined
					: replies?.declinable(job.quotedMessageId ?? recentPush(snapshot), Date.now()),
			hasQuote: !!job.quotedMessageId,
			candidates,
			...refs,
		};
	});
	if (!input || isBareUrl(latest.text)) return;
	let route: DecisionRoute;
	try {
		route = await decide(env, store, input, log, latest.occurredAt, snapshot);
	} catch {
		log.failure("conversation_decision_failed");
		route = { mode: "observe", unavailable: true };
	}
	if (route.unavailable) log.trace.failure = "routing";
	route = acknowledgeResend(store, input, route, log);
	// A signed choice can narrow the original request. It never cancels its restriction.
	if (
		latest.id.startsWith("postback:") &&
		input.quotedThread &&
		route.thread === input.quotedThread
	)
		route.external ??= "normal";
	const effective = routedJob(job, input, route);
	const notice = route.collection ? (effective.quotedMessageId ?? recentPush(snapshot)) : undefined;
	log.routing(
		route.mode,
		input.candidates.length,
		Boolean(route.thread),
		Boolean(input.quotedThread),
		Boolean(route.continued),
	);
	const thread = route.thread ?? crypto.randomUUID();
	const proposal = needsApproval(route);

	const current = linkRequest(input, route, latest);
	return locked(async () => {
		const meta = store.meta();
		if (meta.revision !== snapshot.revision || meta.epoch !== snapshot.epoch) return;
		recordRoute(store, route, effective, input, snapshot, log, env.CF_VERSION_METADATA?.id);
		if (route.mode === "observe") return observeOnly(store, route, latest.id, thread);

		const { resume, history, context } = await selectedContext(
			store,
			route,
			thread,
			latest.occurredAt,
			effective.quotedMessageId,
		);
		if (!route.photo) threads.assign(latest.id, thread, route.originals);
		const requireApproval = proposal || threads.needsApproval(thread);
		const messages = combine(history, route, current);
		const evidence = acceptedEvidence(
			store,
			route,
			thread,
			messages,
			effective.quotedMessageId ?? recentPush(snapshot),
			resume,
		);
		const request = acceptedRequest(
			route,
			evidence.sources,
			evidence.replaced,
			resume?.gap ?? undefined,
		);
		log.trace.purpose = request.purpose ?? log.trace.purpose;
		return {
			thread,
			resume,
			prior: evidence.prior,
			localOnly: evidence.localOnly,
			...request,
			periodRows: evidence.periodRows,
			mode: route.mode,
			job: effective,
			notice,

			reference: route.separate ? undefined : route.thread,
			refersBack: !!(route.refersBack || route.lookup),
			clarification: route.clarification,
			asksTarget: route.asksTarget,
			declineButton: route.declineButton,
			improvement: route.improvement,

			external: route.external,
			tentative: route.tentative,
			spendingDetail: route.spendingDetail === true,
			advice: route.advice === true,
			proposeJob: route.mode === "suggest" && !!route.proposeJob,
			requireApproval,
			photo: route.photo,
			snapshot: {
				revision: snapshot.revision,
				epoch: snapshot.epoch,
				...context,
				messages,
			},
		};
	});
}

function observeOnly(
	store: SessionConversationStore,
	route: DecisionRoute,
	id: string,
	thread: string,
): undefined {
	if (route.unavailable) throw new Error("Routing unavailable");
	if (route.start || route.thread) store.threads.link(id, thread);
}

function traceRoute(log: ConversationLog, input: RoutingInput, route: DecisionRoute) {
	log.trace.topic = input.quotedThread ? "quoted" : route.thread ? "matched" : "new";
	log.trace.purpose = route.asksTarget
		? "target"
		: (route.need ?? route.intent ?? (route.advice ? "advice" : route.mode));
	if (route.mode === "observe") log.trace.stop = "observe";
}
function recordRoute(
	store: SessionConversationStore,
	route: DecisionRoute,
	job: GenerationJob,
	input: RoutingInput,
	snapshot: ConversationSnapshot,
	log: ConversationLog,
	release?: string,
) {
	try {
		const latest = snapshot.messages.at(-1);
		if (!latest) return;
		traceRoute(log, input, route);
		if (route.settingsSource) store.settingsSource(latest.id);
		const { address, proof } = reviewAddress(store, route, job, snapshot, latest.id);
		log.trace.route = log.trace.failure === "routing" ? "unavailable" : route.mode;
		log.trace.recipient = address;
		log.trace.reference = !!(proof || input.quotedThread || input.previousSource);
		store.reviews.start(
			latest.id,
			route.unavailable ? "unavailable" : route.mode,
			address,
			route.intent === "once",
			proof,
			job.quotedMessageId,
			release,
			proof && route.replyGap !== "topic" ? route.replyGap : undefined,
			route.external,
			route.correction,
		);
		if (address !== "passive" && route.mode !== "observe" && !route.clarification) {
			const offered =
				!input.hasQuote && !input.pending
					? (route.offered ?? input.candidates.map((t) => t.id))
					: undefined;
			const correction = verifiedCorrection(store, route, job, snapshot);
			store.reviews.routing(latest.id, offered, correction);
		}
	} catch {
		log.failure("conversation_review_failed");
	}
}

function verifiedCorrection(
	store: SessionConversationStore,
	route: DecisionRoute,
	job: GenerationJob,
	snapshot: ConversationSnapshot,
) {
	if (route.replyGap !== "topic" || !route.thread || !job.quotedMessageId) return;
	const pair = precedingExchange(snapshot.messages);
	if (!pair || pair.user.id.startsWith("postback:")) return;
	const from = store.threads.replyThread(pair.user.id, pair.reply.id);
	const target = store.threads.requestForReply(route.thread, job.quotedMessageId);
	if (from && from !== route.thread && target) return { wrong: pair.user.id, target };
}
function reviewAddress(
	store: SessionConversationStore,
	route: DecisionRoute,
	job: GenerationJob,
	snapshot: ConversationSnapshot,
	id: string,
) {
	const passive = job.passive || (job.followupId && !job.quotedMessageId);
	const linked = passive || route.continued;
	const reply = linked || route.replyGap ? verifiedReply(store, route.thread, snapshot) : undefined;
	const button =
		id.startsWith("postback:") && route.thread
			? store.threads.requestForReply(route.thread, job.quotedMessageId)
			: undefined;
	return {
		address:
			(reply && linked) || button
				? "continuation"
				: (passive && !route.directed) || id.startsWith("postback:")
					? "passive"
					: "direct",
		proof: reply ?? button,
	} as const;
}

function verifiedReply(
	store: SessionConversationStore,
	thread: string | undefined,
	snapshot: ConversationSnapshot,
) {
	if (!thread) return;
	const pair = precedingExchange(snapshot.messages);
	if (pair && store.threads.replyThread(pair.user.id, pair.reply.id) === thread)
		return pair.reply.id;
}

async function selectedContext(
	store: SessionConversationStore,
	route: TurnDecision,
	thread: string,
	before: number,
	quote?: string,
) {
	if (route.separate)
		return {
			resume: undefined,
			history: [],
			context: {} as Pick<ConversationSnapshot, "threadSummary" | "continuation">,
		};
	const resume =
		route.thread && route.mode !== "suggest"
			? store.reviews.resume(thread, before, quote)
			: undefined;
	const summary = store.threads.summaryBefore(thread, before);
	const history = await store.threadHistory(thread, before, undefined, resume);
	return {
		resume,
		history,
		context: {
			...(resume
				? {
						continuation: {
							goal: resume.goal,
							basis: resume.basis,
							request: resume.source,
							purpose: resume.purpose,
							gap: resume.gap,
							month: resume.month,
						},
					}
				: summary
					? { threadSummary: summary }
					: {}),
		},
	};
}

function acceptedEvidence(
	store: SessionConversationStore,
	route: TurnDecision,
	thread: string,
	messages: ConversationSnapshot["messages"],
	quote?: string,
	resume?: import("../infrastructure/memory/reply-context").ResumePoint,
) {
	const use = !!route.thread && !route.separate && route.mode !== "suggest";
	const reply = quote ?? resume?.basis ?? precedingExchange(messages)?.reply.id;
	const targets = use && reply ? store.reviews.targets(thread, reply) : [];
	const notice =
		use && quote && !targets.length ? store.threads.noticeTargets(thread, quote, Date.now()) : [];
	const sources = [...new Set([...targets, ...notice].map((t) => t.kind))];
	const periods = use ? verifiedPeriods(store, thread, messages, reply, quote, resume?.goal) : [];
	return {
		prior: use && reply ? store.reviews.order(thread, reply) : [],
		periodRows: periods,
		replaced: explicitPeriod(periods, messages.at(-1)),
		sources,
		localOnly:
			route.external === "local" ||
			route.need === "local" ||
			targets.some((t) => t.local_only === 1),
	};
}

function verifiedPeriods(
	store: SessionConversationStore,
	thread: string,
	messages: ConversationSnapshot["messages"],
	reply?: string,
	quote?: string,
	goal?: string,
) {
	if (!reply) return [];
	const rows = store.reviews.monthly(thread, messages.at(-1)?.occurredAt ?? 0, quote, 41, goal);
	// Older rows can disambiguate a verified answer, never create a reference.
	return quote || rows.some((r) => r.reply === reply) ? rows : [];
}

function explicitPeriod(
	rows: { month: string | null }[],
	latest?: ConversationSnapshot["messages"][number],
) {
	return !!latest && rows.length > 0 && period(latest.text, latest.occurredAt) !== undefined;
}
