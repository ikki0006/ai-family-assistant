import { isCalendarCommand } from "../application/agent/calendar";
import { originalCandidates, resolveContext } from "../application/context/resolve-context";
import { immediateContinuation } from "../application/conversation/continuation";
import type { ConversationSnapshot } from "../application/conversation/conversation";
import type { RoutingInput } from "../application/decisions/route-conversation";
import { type Route, routeConversation } from "../application/decisions/route-conversation";
import type { GenerationJob } from "../application/ports/generation-queue";
import { createDecisionEngine } from "../infrastructure/ai/gemini-decisions";
import { createGeminiTextGenerator } from "../infrastructure/ai/gemini-text-generator";
import type { SessionConversationStore } from "../infrastructure/memory/session-conversation-store";
import type { ConversationLog } from "../infrastructure/observability/diagnostics";
import type { Bindings } from "./create-app";

async function decide(
	env: Bindings,
	store: SessionConversationStore,
	input: RoutingInput,
	log: ConversationLog,
	before: number,
	snapshot: ConversationSnapshot,
): Promise<Route> {
	if (!input.passive && isCalendarCommand(input.recent.at(-1)?.text ?? "")) return { mode: "read" };
	const { AI, AI_GATEWAY_ID } = env;
	if (
		input.quotedThread ||
		(!input.passive &&
			!input.candidates.length &&
			!input.photos?.length &&
			input.recent.length === 1) ||
		!AI ||
		!AI_GATEWAY_ID ||
		(input.passive && !store.threads.reserveScan(Date.now()))
	)
		return routeConversation(input, undefined);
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
	let route: Route;
	try {
		route = input.continuation
			? { mode: "respond", thread: input.continuation.thread, approval: true }
			: await decide(env, store, input, log, latest.occurredAt, snapshot);
	} catch {
		log.failure("conversation_decision_failed");
		route = { mode: passive ? "observe" : "respond", lookup: true };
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
	return locked(async () => {
		const meta = store.meta();
		if (meta.revision !== snapshot.revision || meta.epoch !== snapshot.epoch) return;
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
			proposeJob: route.mode === "suggest" && !!route.proposeJob,
			requireApproval,
			photo: route.photo,
			snapshot: {
				...snapshot,
				summaries: [],
				...(summary ? { threadSummary: summary } : {}),
				messages: combine(history, route, latest),
			},
		};
	});
}
