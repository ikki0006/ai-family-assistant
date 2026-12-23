import type { ConversationMessage } from "../conversation/conversation";
import type { DecisionEngine, DecisionRequest } from "../ports/decision-engine";
import { routingQuestions } from "../prompts/decisions";
import { assistantNames } from "../prompts/identity";

export interface ThreadCandidate {
	title?: string;
	summary?: string;
	status?: string;
	id: string;
	messages: ConversationMessage[];
}
export interface RoutingInput {
	recent: ConversationMessage[];
	candidates: ThreadCandidate[];
	passive: boolean;
	quotedThread?: string;
}
export type Route = {
	mode: "respond" | "observe" | "suggest" | "read" | "confirm";
	thread?: string;
	start?: boolean;
};

export function decisionRequest({ recent, candidates }: RoutingInput): DecisionRequest {
	const speakers = new Map<string, number>();
	function excerpt(m: ConversationMessage) {
		if (!speakers.has(m.speaker)) speakers.set(m.speaker, speakers.size + 1);
		return {
			speaker: m.role === "assistant" ? "bot" : speakers.get(m.speaker),
			text: m.text.slice(0, 240),
		};
	}
	const criteria: Record<string, string> = { new: "新規の話題", unrelated: "無関係・判別不能" };
	const threads = candidates.map(({ messages, title, summary, status }, i) => {
		const key = `t${i}`;
		criteria[key] = `threadsの${key}の続き`;
		return {
			key,
			title,
			summary: summary?.slice(0, 240),
			status,
			history: messages.slice(-3).map(excerpt),
		};
	});
	const latest = recent.at(-1);
	if (!latest) throw new Error("Missing latest message");
	return {
		input: JSON.stringify({
			assistant: assistantNames,
			threads,
			recent: recent.slice(-5, -1).map(excerpt),
			latest: { ...excerpt(latest), text: latest.text.slice(0, 2000) },
		}),
		questions: {
			directed_to_bot: { type: "noul", instructions: routingQuestions.directed_to_bot },
			should_participate: { type: "noul", instructions: routingQuestions.should_participate },
			schedule_read: { type: "noul", instructions: routingQuestions.schedule_read },
			thread: { type: "choice", instructions: routingQuestions.thread, criteria },
		},
	};
}
function certain(value: { noul: number; confidence: number }, minimum = 0.95, confidence = 0.9) {
	return value.noul >= minimum && value.confidence >= confidence;
}
export async function routeConversation(
	input: RoutingInput,
	engine: DecisionEngine | undefined,
): Promise<Route> {
	if (input.quotedThread && !input.passive) return { mode: "respond", thread: input.quotedThread };
	const fallback: Route = { mode: input.passive ? "observe" : "respond" };
	if (!engine || (!input.passive && !input.candidates.length)) return fallback;
	const {
		directed_to_bot: direct,
		should_participate: suggest,
		schedule_read: read,
		thread,
	} = await engine.decide(decisionRequest(input));
	const match = matchThread(input, thread);
	if (!input.passive || certain(direct))
		return { mode: certain(read) ? "read" : "respond", ...match };
	if (certain(direct, 0.6, 0.6)) return { mode: "confirm", ...match };
	if (certain(suggest)) return { mode: "suggest", ...match };
	if (thread.choice === "new" && thread.confidence >= 0.8) return { mode: "observe", start: true };
	return { ...fallback, ...match };
}

function matchThread(input: RoutingInput, thread: { choice: string; confidence: number }) {
	const candidate = input.candidates.find((_, i) => thread.choice === `t${i}`);
	return candidate && thread.confidence >= 0.8 ? { thread: candidate.id } : {};
}
