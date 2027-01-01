import { contextSize } from "../conversation/build-context";
import { precedingExchange } from "../conversation/continuation";
import {
	type ConversationMessage,
	conversationBudgetBytes,
	priorTurns,
} from "../conversation/conversation";
import { assistantNames } from "../prompts/identity";
export interface ThreadCandidate {
	monthly?: boolean;
	matchesTarget?: boolean;
	resume?:
		| {
				goal: ConversationMessage;
				kind: string | null;
				purpose: string;
				month: string | null;
				gap: string | null;
		  }
		| undefined;
	originals?: ConversationMessage[];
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
	hasQuote?: boolean;
	quotedThread?: string;
	investigation?: boolean;
	quotedBot?: string;
	// Opaque button data stays on the server, outside routingContext.
	declinable?: { thread: string; button: string } | undefined;
	pending?: {
		text: string;
		improvement: boolean;
		thread: string;
		latest?: boolean;
		target?: boolean;
		explained?: boolean;
	};
	previous?: string;
	// Candidate context only. Never used to authorize a continuation or an action.
	topicHint?: string;
	// Server-verified single source of the same speaker's delivered reply. Never part of the prompt.
	previousSource?: string;
	priorMonthly?: boolean;
	// Exactly one usable month in this request, independently of past turns.
	statedMonth?: boolean;
	moreCandidates?: boolean;
	photos?: { id: string; at: number }[];
}

function clean(text: string) {
	return text.replace(/https?:\/\/[^\s<>「」『』]+/gi, "[URL]");
}
function clip(text: string, limit: number) {
	const chars = Array.from(clean(text));
	if (chars.length <= limit) return chars.join("");
	const tail = Math.max(1, Math.floor(limit / 3));
	return `${chars.slice(0, limit - tail).join("")}…${chars.slice(-tail).join("")}`;
}

// A question can be part of an exchange without making the user's next
// message feedback, a confirmed answer or permission to act.
export function deliveredPair(input: RoutingInput, speaker: "same" | "other" = "same") {
	const pair = precedingExchange(input.recent, speaker);
	if (
		pair?.reply.id.startsWith("answer:") &&
		!pair.latest.id.startsWith("postback:") &&
		!pair.user.id.startsWith("postback:")
	)
		return pair;
}
// Verify both delivered replies in one topic when the speaker returns
// after a different participant's question. Neither reply conveys consent.
export function sharedDiscussion(input: RoutingInput, thread: string) {
	const point = input.candidates.find((candidate) => candidate.id === thread);
	if (!point || point.matchesTarget === false || (input.previous && input.previous !== thread))
		return;
	const other = deliveredPair(input, "other");
	if (!other) return;
	const earlier = deliveredPair({ ...input, recent: [...input.recent.slice(0, -3), other.latest] });
	if (!earlier) return;
	const replies = point.messages.filter((m) => m.role === "assistant").map((m) => m.id);
	if (replies.includes(other.reply.id) && replies.includes(earlier.reply.id)) return other.reply.id;
}

// Recipient evidence only. No topic, approval or permission follows from the
// previous exchange, including when a skipped message separates the two turns.
export function sharedAnswer(input: RoutingInput) {
	if (!input.passive || input.hasQuote || input.quotedBot || input.investigation) return;
	const { pending } = input;
	if (pending) {
		if (pending.latest !== false || pending.improvement || pending.target) return;
		return sharedDiscussion(input, pending.thread);
	}
	// The speaker may have an older topic of their own. The immediate
	// exchange remains shared and never counts as an answer to that speaker.
	return (
		deliveredPair(input, "other")?.reply.id ?? (input.previous ? undefined : unansweredReply(input))
	);
}
function unansweredReply(input: RoutingInput) {
	const window = input.recent.slice(-priorTurns - 1);
	const i = window.map((m) => m.role).lastIndexOf("assistant");
	if (i < 1 || i >= window.length - 2) return;
	const pair = deliveredPair({ ...input, recent: window.slice(i - 1, i + 2) });
	if (!pair) return;
	if (
		window
			.slice(i + 1)
			.some(
				(m) =>
					m.speaker !== pair.user.speaker ||
					m.id.startsWith("postback:") ||
					m.occurredAt < pair.reply.occurredAt,
			)
	)
		return;
	return pair.reply.id;
}

// One immutable event window. Each body appears once even when also in a topic.
export function routingContext(
	input: RoutingInput,
	monthly = false,
	limit = conversationBudgetBytes,
) {
	const { recent, candidates, pending, quotedBot } = input;
	const latest = recent.at(-1);
	if (!latest) throw Error("Missing latest message");
	const earlier = recent.slice(-(priorTurns + 1), -1);
	const speakers = new Map<string, number>();
	function excerpt(m: ConversationMessage, limit: number) {
		if (!speakers.has(m.speaker)) speakers.set(m.speaker, speakers.size + 1);
		return {
			speaker: m.role === "assistant" ? "bot" : speakers.get(m.speaker),
			text: clip(m.text, limit),
		};
	}
	const refs = new Map(earlier.map((m, i) => [m.id, i]));
	const topic = input.previous ?? input.topicHint;
	const previous = candidates.findIndex((c) => c.id === topic);

	const exchange = topic ? precedingExchange(recent) : undefined;
	const shared = sharedAnswer(input);
	const lastAnswer = shared ? refs.get(shared) : undefined;
	const dialogue =
		exchange && deliveredPair(input)
			? "本人の相談に秘書が回答した直後"
			: shared
				? "グループへの秘書の回答後"
				: undefined;
	function metadata() {
		return {
			assistant: assistantNames,
			lastAnswer,
			replyToSelf: exchange
				? {
						request: refs.get(exchange.user.id),
						reply: refs.get(exchange.reply.id),
						awaitingAnswer: pending?.latest === true,
					}
				: undefined,
			monthlyReview: monthly || undefined,
			previousTopic: previous >= 0 ? `t${previous}` : undefined,
			previousResult: input.previousSource ? true : undefined,
			quotedTopic: input.quotedThread ? true : undefined,
			quotedBot: quotedBot ? clip(quotedBot, 500) : undefined,
			investigation: input.investigation || undefined,
			pending: pending
				? {
						text: clip(pending.text, 500),
						improvement: pending.improvement,
						target: pending.target,
					}
				: undefined,
			moreCandidates: input.moreCandidates || undefined,
		};
	}
	const fixed = metadata();
	for (const size of [500, 240, 120, 80, 40, 24, 16, 8, 4, 2, 1]) {
		const current = excerpt(latest, size >= 8 ? 5000 : size * 200);
		const truncated = current.text !== clean(latest.text);
		const reference = (m: ConversationMessage) =>
			refs.has(m.id) ? { ref: refs.get(m.id) } : excerpt(m, Math.max(4, Math.floor(size / 2)));

		function describe(title?: string, summary?: string) {
			return {
				title: title && size >= 16 ? clip(title, Math.min(60, size)) : undefined,
				summary: summary && size >= 24 ? clip(summary, Math.min(240, size * 2)) : undefined,
			};
		}
		const threads = candidates.map(({ messages, title, summary, status, monthly, resume }, i) => ({
			monthly: monthly || undefined,
			key: `t${i}`,
			goal: resume ? reference(resume.goal) : undefined,
			result: resume ? [resume.kind, resume.purpose, resume.month, resume.gap] : undefined,
			...describe(title, resume ? undefined : summary),
			status,
			history: messages.slice(size >= 8 ? -3 : -1).map(reference),
		}));
		const body = JSON.stringify({
			...fixed,
			threads,
			recent: earlier.map((m, n) => {
				// Keep the previous answer's reasoning when older turns need clipping.
				const priorAnswer = n === earlier.length - 1 && m.role === "assistant";
				const turn =
					m === exchange?.user ? "request" : m === exchange?.reply ? "answer" : undefined;
				return { n, turn, ...excerpt(m, priorAnswer && size >= 40 ? 1200 : size) };
			}),
			dialogue,
			latest: current,
			truncated: truncated || undefined,
		});
		if (contextSize(JSON.stringify(body)) <= limit) return body;
	}
	throw Error("Routing input too large");
}
