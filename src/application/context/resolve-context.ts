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
	find: (query: string) => Promise<ThreadCandidate[]>,
) {
	const tried: string[] = [];
	let candidates = input.candidates;
	let best = initial;
	const recent = input.recent.slice(-5).map((m) => ({ role: m.role, text: m.text.slice(0, 1000) }));
	for (let i = 0; i < 3; i++) {
		const query = (
			await generator.generate({
				system: lookupPrompt,
				messages: [{ role: "user", content: JSON.stringify({ recent, tried }) }],
			})
		).trim();
		if (!query || query.length > 60 || tried.includes(query)) break;
		tried.push(query);
		const matches = await find(query);
		if (!matches.length) continue;
		candidates = [
			...matches,
			...candidates.filter((t) => !matches.some((m) => m.id === t.id)),
		].slice(0, 12);
		const { pending: _pending, previous: _previous, ...topic } = input;
		const next = await routeConversation({ ...topic, candidates, passive: false }, engine);
		if (!next.lookup || next.thread) best = next;
		if (!next.lookup) break;
	}
	// A lookup can refine the topic, never the authority or intent of the turn.
	const { improvement: _ignored, finance: _finance, preview: _preview, ...resolved } = best;
	return {
		...resolved,
		mode: initial.mode,
		...(initial.improvement ? { improvement: initial.improvement } : {}),
		...(initial.preview ? { preview: initial.preview } : {}),
		...(initial.finance ? { finance: initial.finance } : {}),
		rounds: tried.length,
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
		if (group.length < 3) group.unshift(m);
		byTopic.set(id, group);
	}
	return [...byTopic].map(([id, originals]) => ({ id, messages: originals, originals }));
}
