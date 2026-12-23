import type { ConversationSnapshot } from "../application/conversation/conversation";
import { type Route, routeConversation } from "../application/decisions/route-conversation";
import type { GenerationJob } from "../application/ports/generation-queue";
import { createDecisionEngine } from "../infrastructure/ai/gemini-decisions";
import type { SessionConversationStore } from "../infrastructure/memory/session-conversation-store";
import type { ConversationLog } from "../infrastructure/observability/diagnostics";
import type { Bindings } from "./create-app";

export async function routeThread(
	env: Bindings,
	store: SessionConversationStore,
	job: GenerationJob,
	snapshot: ConversationSnapshot,
	locked: <T>(fn: () => Promise<T>) => Promise<T>,
	log: ConversationLog,
) {
	const latest = snapshot.messages.at(-1);
	if (!latest) return;
	const passive = job.passive === true;
	const threads = store.threads;
	const input = await locked(async () => {
		const meta = store.meta();
		if (meta.revision !== snapshot.revision || meta.epoch !== snapshot.epoch) return;
		const quotedThread = threads.anchor(job.quotedMessageId, job.followupId);
		const candidates = quotedThread
			? []
			: await store.threadCandidates(latest.occurredAt, latest.text);
		return {
			passive,
			recent: snapshot.messages,
			candidates,
			...(quotedThread ? { quotedThread } : {}),
		};
	});
	if (!input) return;
	const needsCall = passive || input.candidates.length > 0;
	let route: Route;
	try {
		const engine =
			needsCall && env.AI && env.AI_GATEWAY_ID && (!passive || threads.reserveScan(Date.now()))
				? createDecisionEngine(env.AI, env.AI_GATEWAY_ID, log)
				: undefined;
		route = await routeConversation(input, engine);
	} catch {
		log.failure("conversation_decision_failed");
		route = { mode: passive ? "observe" : "respond" };
	}
	log.routing(
		route.mode,
		input.candidates.length,
		Boolean(route.thread),
		Boolean(input.quotedThread),
	);
	return locked(async () => {
		const meta = store.meta();
		if (meta.revision !== snapshot.revision || meta.epoch !== snapshot.epoch) return;
		if (route.mode === "observe") {
			if (route.start || route.thread) threads.link(latest.id, route.thread ?? crypto.randomUUID());
			return;
		}
		const thread = route.thread ?? crypto.randomUUID();
		const history = route.thread ? await store.threadHistory(thread, latest.occurredAt) : [];
		const summary = threads.summaryBefore(thread, latest.occurredAt);
		threads.link(latest.id, thread);
		return {
			thread,
			mode: route.mode,
			snapshot: {
				...snapshot,
				summaries: [],
				...(summary ? { threadSummary: summary } : {}),
				messages: [...history.filter((m) => m.id !== latest.id), latest],
			},
		};
	});
}
