import { originalCandidates, resolveContext } from "../application/context/resolve-context";
import { immediateContinuation, precedingExchange } from "../application/conversation/continuation";
import type { ConversationSnapshot } from "../application/conversation/conversation";
import type { RoutingInput } from "../application/decisions/route-conversation";
import { type Route, routeConversation } from "../application/decisions/route-conversation";
import { mayRequestReminder } from "../application/memory/review-requests";
import type { GenerationJob } from "../application/ports/generation-queue";
import { createDecisionEngine } from "../infrastructure/ai/gemini-decisions";
import { createGeminiTextGenerator } from "../infrastructure/ai/gemini-text-generator";
import type { SessionConversationStore } from "../infrastructure/memory/session-conversation-store";
import type { ConversationLog } from "../infrastructure/observability/diagnostics";
import type { Bindings } from "./create-app";

export type Routed = NonNullable<Awaited<ReturnType<typeof routeThread>>>;

type DecisionRoute = Route & { unavailable?: boolean };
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
	if (input.quotedThread) return routeConversation(input, undefined);
	if (!AI || !AI_GATEWAY_ID || (input.passive && !store.threads.reserveScan(Date.now())))
		return { ...(await routeConversation(input, undefined)), unavailable: true };
	const engine = createDecisionEngine(AI, AI_GATEWAY_ID, log);
	const initial = await routeConversation(input, engine);
	if (!initial.lookup || initial.mode === "observe") return initial;
	const result = await resolveContext(
		input,
		initial,
		engine,
		createGeminiTextGenerator(AI, AI_GATEWAY_ID, log, 8000),
		async (query) => {
			const rows = await store.originals({ query, limit: 10 }, before);
			const meta = store.meta();
			if (meta.epoch !== snapshot.epoch || meta.revision !== snapshot.revision)
				throw Error("Stale context");
			return originalCandidates(rows, (id) => store.threads.anchor(id) ?? crypto.randomUUID());
		},
	);
	log.context(result.rounds, !!result.thread);
	return { ...result, lookup: true };
}
function needsApproval(route: Route) {
	return route.mode === "suggest" || !!route.approval || !!route.lookup || !!route.originals;
}
function combine(
	history: ConversationSnapshot["messages"],
	route: Route,
	latest: ConversationSnapshot["messages"][number],
) {
	const selected = new Map((route.originals ?? []).map((m) => [m.id, m]));
	return [
		...history.filter((m) => m.id !== latest.id && !selected.has(m.id)),
		...selected.values(),
		latest,
	];
}

function continuationRoute(
	store: SessionConversationStore,
	job: GenerationJob,
	snapshot: ConversationSnapshot,
	historyRequest: boolean,
) {
	if (!job.passive || job.quotedMessageId || job.followupId || historyRequest) return;
	const pair = immediateContinuation(snapshot.messages);
	if (!pair) return;
	const thread = store.threads.replyThread(pair.userId, pair.replyId);
	if (thread) return { thread, clarification: pair.clarification };
}

export async function routeThread(
	env: Bindings,
	store: SessionConversationStore,
	job: GenerationJob,
	snapshot: ConversationSnapshot,
	locked: <T>(fn: () => Promise<T>) => Promise<T>,
	log: ConversationLog,
	photos: { id: string; at: number }[] = [],
	historyRequest = false,
) {
	const latest = snapshot.messages.at(-1);
	if (!latest) return;
	const passive = job.passive === true;
	const threads = store.threads;
	const input = await locked(async () => {
		const meta = store.meta();
		if (meta.revision !== snapshot.revision || meta.epoch !== snapshot.epoch) return;

		const continuation = continuationRoute(store, job, snapshot, historyRequest);
		if (continuation) return { continuation, passive, recent: snapshot.messages, candidates: [] };
		const quotedThread = historyRequest
			? undefined
			: threads.anchor(job.quotedMessageId, job.followupId);
		const candidates: RoutingInput["candidates"] = quotedThread
			? []
			: await store.threadCandidates(latest.occurredAt, latest.text);
		const unassigned = snapshot.messages
			.slice(0, -1)
			.reverse()
			.filter((m) => !threads.anchor(m.id))
			.slice(0, 3);
		candidates.push(...originalCandidates(unassigned, () => crypto.randomUUID()));
		return {
			passive,
			photos,
			recent: snapshot.messages,
			candidates,
			...(quotedThread ? { quotedThread } : {}),
		};
	});
	if (!input) return;
	let route: DecisionRoute;
	try {
		route = input.continuation
			? { mode: "respond", thread: input.continuation.thread, approval: true }
			: await decide(env, store, input, log, latest.occurredAt, snapshot);
	} catch {
		log.failure("conversation_decision_failed");
		route = { mode: passive ? "observe" : "respond", lookup: true, unavailable: true };
	}
	if (historyRequest) route.mode = "read";
	log.routing(
		route.mode,
		input.candidates.length,
		Boolean(route.thread),
		Boolean("quotedThread" in input && input.quotedThread),
		Boolean(input.continuation),
	);
	const thread = route.thread ?? crypto.randomUUID();
	const proposal = needsApproval(route);
	const finance = historyRequest || job.followupId ? undefined : route.finance;
	return locked(async () => {
		const meta = store.meta();
		if (meta.revision !== snapshot.revision || meta.epoch !== snapshot.epoch) return;
		recordRoute(store, route, job, snapshot, log, env.CF_VERSION_METADATA?.id);
		if (route.mode === "observe") {
			if (route.start || route.thread) threads.link(latest.id, thread);
			return;
		}

		const history = await store.threadHistory(thread, latest.occurredAt);
		const summary = threads.summaryBefore(thread, latest.occurredAt);
		if (!route.photo) threads.assign(latest.id, thread, route.originals);
		const requireApproval = proposal || threads.needsApproval(thread);
		return {
			thread,
			mode: route.mode,
			clarification: input.continuation?.clarification,
			improvement: route.improvement,
			finance,
			proposeJob: route.mode === "suggest" && !!route.proposeJob,
			requireApproval,
			photo: route.photo,
			snapshot: {
				...snapshot,
				...(summary ? { threadSummary: summary } : {}),
				messages: combine(history, route, latest),
			},
		};
	});
}

function recordRoute(
	store: SessionConversationStore,
	route: DecisionRoute,
	job: GenerationJob,
	snapshot: ConversationSnapshot,
	log: ConversationLog,
	release?: string,
) {
	try {
		const latest = snapshot.messages.at(-1);
		if (!latest) return;
		const { address, proof } = reviewAddress(store, route, job, snapshot, latest.id);
		store.reviews.start(
			latest.id,
			route.unavailable ? "unavailable" : route.mode,
			address,
			mayRequestReminder(latest.text),
			proof,
			job.quotedMessageId,
			release,
		);
	} catch {
		log.failure("conversation_review_failed");
	}
}

function reviewAddress(
	store: SessionConversationStore,
	route: DecisionRoute,
	job: GenerationJob,
	snapshot: ConversationSnapshot,
	id: string,
) {
	const passive = job.passive || (job.followupId && !job.quotedMessageId);
	const pair = passive && route.thread ? precedingExchange(snapshot.messages) : undefined;
	const button =
		id.startsWith("postback:") && route.thread
			? store.threads.requestForReply(route.thread, job.quotedMessageId)
			: undefined;
	const continuation =
		pair && store.threads.replyThread(pair.user.id, pair.reply.id) === route.thread;
	return {
		address:
			continuation || button
				? "continuation"
				: passive || id.startsWith("postback:")
					? "passive"
					: "direct",
		proof: continuation ? pair.reply.id : button,
	} as const;
}
