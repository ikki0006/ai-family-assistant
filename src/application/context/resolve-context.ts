import type { ConversationMessage } from "../conversation/conversation";
import {
	type Route,
	type RoutingInput,
	type ThreadCandidate,
	refineTopic,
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
	const rounds = queries.length;
	if (!matches.length) return { ...initial, rounds };
	const all = [...matches, ...input.candidates.filter((t) => !matches.some((m) => m.id === t.id))];
	const candidates = all.slice(0, 12);
	offered?.(candidates);
	const { pending: _pending, previous: _previous, declinable: _declinable, ...topic } = input;
	const selected = await refineTopic(
		{ ...topic, candidates, moreCandidates: all.length > 12, passive: false },
		engine,
	);
	if (selected.lookup || (initial.asksTarget && !selected.thread)) return { ...initial, rounds };
	const { mode, external, need, directed, improvement, intent } = initial;
	return {
		...selected,
		mode,
		rounds,
		lookup: true,
		...(selected.thread &&
			selected.thread === initial.thread &&
			initial.continued !== undefined && { continued: initial.continued }),
		...(external && { external }),
		...(initial.tentative && { tentative: true as const }),
		...(initial.approval && { approval: true }),
		...(need && { need }),
		...(directed && { directed }),
		...(improvement && { improvement }),
		...(intent && { intent }),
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
