import type { ConversationMessage } from "../conversation/conversation";
import {
	type Route,
	type RoutingInput,
	type ThreadCandidate,
	routeConversation,
} from "../decisions/route-conversation";
import type { DecisionEngine } from "../ports/decision-engine";
import type { TextGenerator } from "../ports/text-generator";
import { lookupPrompt } from "../prompts/context";

export async function resolveContext(
	input: RoutingInput,
	initial: Route,
	engine: DecisionEngine,
	generator: TextGenerator,
	find: (queries: string[]) => Promise<ThreadCandidate[]>,
) {
	const recent = input.recent.slice(-5).map((m) => ({ role: m.role, text: m.text.slice(0, 1000) }));
	const raw = await generator.generate({
		system: lookupPrompt,
		messages: [{ role: "user", content: JSON.stringify({ recent }) }],
	});
	const queries = [...new Set(raw.split("\n").map((q) => q.trim().normalize("NFKC").toLowerCase()))]
		.filter((q) => q && q.length <= 60)
		.slice(0, 3);
	const matches = queries.length ? await find(queries) : [];
	let best = initial;
	if (matches.length) {
		const candidates = [
			...matches,
			...input.candidates.filter((t) => !matches.some((m) => m.id === t.id)),
		].slice(0, 12);
		const { pending: _pending, previous: _previous, ...topic } = input;
		const next = await routeConversation({ ...topic, candidates, passive: false }, engine);
		if (!next.lookup || next.thread) best = next;
	}
	// A lookup can refine the topic, never the authority or intent of the turn.
	const { improvement: _ignored, intent: _intent, ...resolved } = best;
	return {
		...resolved,
		mode: initial.mode,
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
