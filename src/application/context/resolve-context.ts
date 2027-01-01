import type { ConversationMessage } from "../conversation/conversation";
import {
	type Route,
	type RoutingInput,
	type ThreadCandidate,
	routeConversation,
} from "../decisions/route-conversation";
import { routingContext } from "../decisions/routing-context";
import type { DecisionEngine } from "../ports/decision-engine";
import type { TextGenerator } from "../ports/text-generator";
import { lookupPrompt } from "../prompts/context";

export async function resolveContext(
	input: RoutingInput,
	initial: Route,
	engine: DecisionEngine,
	generator: TextGenerator,
	find: (queries: string[]) => Promise<ThreadCandidate[]>,
	offered?: (topics: ThreadCandidate[]) => void,
) {
	const recent = routingContext({ ...input, candidates: [] });
	const raw = await generator.generate({
		system: lookupPrompt,
		messages: [{ role: "user", content: recent }],
	});
	const queries = [...new Set(raw.split("\n").map((q) => q.trim().normalize("NFKC").toLowerCase()))]
		.filter((q) => q && q.length <= 60)
		.slice(0, 3);
	const matches = queries.length ? await find(queries) : [];
	let best = initial;
	if (matches.length) {
		const all = [
			...matches,
			...input.candidates.filter((t) => !matches.some((m) => m.id === t.id)),
		];
		const candidates = all.slice(0, 12);
		offered?.(candidates);
		const { pending: _pending, previous: _previous, declinable: _declinable, ...topic } = input;
		const next = await routeConversation(
			{ ...topic, candidates, moreCandidates: all.length > 12, passive: false },
			engine,
		);
		if (!next.lookup || next.thread) best = next;
	}
	// A lookup can refine the topic, never the authority or intent of the turn.
	const {
		improvement: _ignored,
		intent: _intent,
		need: _need,
		external: _policy,
		...resolved
	} = best;
	return {
		...resolved,
		mode: initial.mode,
		...(initial.external ? { external: initial.external } : {}),
		...(initial.need ? { need: initial.need } : {}),
		...(initial.directed ? { directed: true as const } : {}),
		...(initial.improvement ? { improvement: initial.improvement } : {}),
		...(initial.intent ? { intent: initial.intent } : {}),
		rounds: queries.length,
	};
}

export function originalCandidates(
	messages: ConversationMessage[],
	topic: (id: string) => string,
): ThreadCandidate[] {
	const byTopic = new Map<string, ConversationMessage[]>();
	for (const m of messages) {
		const id = topic(m.id);
		const group = byTopic.get(id) ?? [];
		if (group.length < 3) group.push(m);
		byTopic.set(id, group);
	}
	return [...byTopic].map(([id, originals]) => {
		originals.sort((a, b) => a.occurredAt - b.occurredAt);
		return { id, messages: originals, originals };
	});
}
