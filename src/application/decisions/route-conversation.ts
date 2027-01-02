import { contextSize } from "../conversation/build-context";
import { clarification, precedingExchange } from "../conversation/continuation";
import type { ConversationMessage, ConversationMode } from "../conversation/conversation";
import type { DecisionEngine, DecisionRequest } from "../ports/decision-engine";
import {
	type evidenceQuestion,
	externalQuestion,
	intentCriteria,
	relationQuestion,
	replyQualityQuestion,
	replyRecipient,
	routingQuestions,
	suggestionRelation,
} from "../prompts/decisions";
import { type RoutingInput, deliveredPair, routingContext, sharedAnswer } from "./routing-context";

export type { RoutingInput, ThreadCandidate } from "./routing-context";
const topicThreshold = 0.8;
export type Route = {
	mode: ConversationMode;
	tentative?: true;
	correction?: true;
	external?: keyof typeof externalQuestion.criteria | "unknown" | "review" | "reuse_only" | "reuse";
	directed?: true;
	spendingDetail?: boolean;
	advice?: true;
	need?: Exclude<keyof typeof evidenceQuestion.criteria, "none">;
	replyGap?: "context" | "initiative" | "topic";
	answered?: boolean;
	continued?: boolean;
	collection?: boolean;
	clarification?: string | undefined;
	asksTarget?: true;
	thread?: string;
	start?: boolean;
	proposeJob?: boolean;
	improvement?: "ask" | "consult" | "withdraw" | "investigate";
	intent?: Exclude<keyof typeof intentCriteria, "other" | "investigate">;
	lookup?: boolean;
	refersBack?: true;
	declineButton?: string;
	approval?: boolean;
	photo?: string;
	originals?: ConversationMessage[];
};

function reviewable(input: RoutingInput) {
	if (
		((input.hasQuote || input.quotedBot) && !input.quotedThread) ||
		input.investigation ||
		input.pending
	)
		return false;
	return !!deliveredPair(input);
}

function threadQuestion({ candidates, photos = [] }: RoutingInput) {
	const criteria: Record<string, string> = {
		search: "過去の話を指すが、根拠の発言が足りない。原文を検索",
		new: "新規の話題",
		unrelated: "無関係・判別不能",
	};
	photos.forEach((photo, i) => {
		criteria[`p${i}`] = `画像を再確認 ${new Date(photo.at).toISOString()}`;
	});
	candidates.forEach((_, i) => {
		criteria[`t${i}`] = `threadsのt${i}の続き`;
	});
	criteria.ambiguous = "複数の相談が同程度に当てはまり、対象を一つに絞れない";
	return { type: "choice" as const, instructions: routingQuestions.thread, criteria };
}
function requestFor<Q extends DecisionRequest["questions"]>(input: RoutingInput, questions: Q) {
	const limit = 19900 - contextSize(JSON.stringify(questions));
	return { questions, input: routingContext(input, monthlyContext(input), limit) };
}

// Only actions that have a separate confirmation or presentation protocol.
// The secretary selects sources, reads and analysis from the available tools.
const { spending: _spending, household: _household, ...commands } = intentCriteria;
export function decisionRequest(input: RoutingInput) {
	const exchange = input.passive && (deliveredPair(input) || sharedAnswer(input));
	const pending = input.pending || input.investigation || (input.quotedThread && input.previous);
	const questions = {
		directed_to_bot: exchange
			? replyRecipient
			: { type: "noul", instructions: routingQuestions.directed_to_bot },
		external: externalQuestion,
		...(reviewable(input) ? { reply_quality: replyQualityQuestion } : {}),
		...(input.declinable
			? { relation: suggestionRelation }
			: pending
				? { relation: relationQuestion }
				: {}),
		...(input.passive
			? {
					should_participate: { type: "noul", instructions: routingQuestions.should_participate },
					should_propose_job: { type: "noul", instructions: routingQuestions.should_propose_job },
				}
			: {}),
		improvement_request: { type: "noul", instructions: routingQuestions.improvement_request },
		intent: { type: "choice", instructions: routingQuestions.intent, criteria: commands },
		thread: threadQuestion(input),
	} satisfies DecisionRequest["questions"];
	return requestFor(input, questions);
}
// History can refine which thread supplies context. It does not reopen the request.
export async function refineTopic(
	input: RoutingInput,
	engine: DecisionEngine,
): Promise<Partial<Route>> {
	const request = requestFor(input, { thread: threadQuestion(input) });
	if (JSON.parse(request.input).truncated) return {};
	const { thread } = await engine.decide(request);
	if (thread.choice === "ambiguous") return clarifyTopic();
	return matchThread(input, thread);
}
function certain(value: { noul: number; confidence: number }, minimum = 0.95, confidence = 0.9) {
	return value.noul >= minimum && value.confidence >= confidence;
}
function worthwhile(
	proposal: { noul: number; confidence: number } | undefined,
	read: { noul: number; confidence: number },
) {
	return proposal && certain(proposal) && !certain(read);
}
export async function routeConversation(
	input: RoutingInput,
	engine: DecisionEngine | undefined,
): Promise<Route> {
	if (!engine && input.previous && input.quotedThread)
		return {
			mode: "respond",
			approval: true,
			clarification: "通知に関する確認ですか？ 調べたい対象を教えてください。",
		};
	if (!engine && (input.pending || input.investigation)) return { mode: "observe" };
	if (
		input.quotedThread &&
		!input.passive &&
		(!engine || input.recent.at(-1)?.id.startsWith("postback:"))
	)
		return { mode: "respond", thread: input.quotedThread };
	if (!engine) return fallbackRoute(input.passive || !!input.pending);
	const request = decisionRequest(input);
	const answers = await engine.decide(request);
	return finishDecision(input, request, answers);
}

function ignored(direct: Answers["directed_to_bot"]) {
	return direct.choice && (direct.choice !== "assistant" || direct.confidence < 0.6);
}
function finishDecision(input: RoutingInput, request: DecisionRequest, a: Answers): Route {
	const direct = a.directed_to_bot;
	if (JSON.parse(request.input).truncated)
		return {
			mode: input.passive && !certain(direct) ? "observe" : "read",
			approval: true,
			external: "unknown",
		};
	if (input.declinable && a.relation?.choice === "dismiss_suggestion")
		return declineSuggestion(input, a);
	if (input.passive && ignored(direct))
		return { mode: "observe", ...observedTopic(input, a.thread) };
	if (input.passive && !direct.choice && !certain(direct, 0.6, 0.6)) return passiveRoute(input, a);
	let route = chooseContext(input, a);
	if (route.mode === "observe") return route;
	if (input.passive) route = passivePermissions(input, route, a);
	if (request.questions.reply_quality) recordGap(route, input, a);
	if (a.external) route.external ??= externalPolicy(a.external);
	return route;
}
function recordGap(route: Route, input: RoutingInput, a: Answers) {
	const gap = a.reply_quality;
	if (
		gap &&
		gap.confidence >= 0.95 &&
		route.thread &&
		!route.improvement &&
		validGap(input, gap.choice)
	)
		route.replyGap = gap.choice;
}
function passivePermissions(input: RoutingInput, route: Route, a: Answers): Route {
	const independent = a.thread.choice === "new" && a.thread.confidence >= 0.9;
	if (!certain(a.directed_to_bot) || (sharedAnswer(input) && !independent)) {
		return {
			mode: "read",
			approval: true,
			directed: true,
			...(route.thread ? { thread: route.thread } : {}),
			...(route.external ? { external: route.external } : {}),
		};
	}
	return { ...route, directed: true, approval: true };
}
function chooseContext(input: RoutingInput, a: Answers): Route {
	const response = responseRoute(a.improvement_request, a.intent);
	if (input.investigation && !input.passive)
		return investigationRoute(input, response, a.intent, a.relation);
	if (input.pending) {
		const answer = relationRoute(input, a.relation, response);
		if (answer && answer.mode !== "observe") return answer;
	}
	if (input.quotedThread) {
		if (input.previous) return quotedNotice(response, input.quotedThread, a.relation);
		return { ...response, thread: input.quotedThread, approval: true };
	}
	const match = matchThread(input, a.thread);
	if ("thread" in match && match.thread)
		return { ...response, ...match, continued: true, approval: true };
	// Thread selection is a filing hint. The model can consult the original
	// conversation even without a match. An uncertain target grants no authority.
	if (a.thread.choice === "ambiguous" || a.thread.choice === "search")
		return { mode: "read", approval: true, refersBack: true, external: "local" };
	return { ...response, ...match, ...(input.pending ? { approval: true } : {}) };
}
function externalPolicy(policy: Answers["external"]) {
	if (!policy) return "unknown";
	if (policy.choice === "local") return "local";
	// A weak name-only exception is a restriction, never permission. A later
	// explicit request can be checked against its author and original subject.
	if (policy.choice === "named" && policy.confidence < 0.9) return "local";
	if (policy.confidence < 0.9)
		return policy.choice === "normal"
			? "review"
			: policy.choice === "reuse"
				? "reuse_only"
				: "unknown";
	const { choice } = policy;
	return choice === "normal" || choice === "reuse" || choice === "named" ? choice : "unknown";
}
function declineSuggestion(
	input: RoutingInput,
	answers: Awaited<ReturnType<DecisionEngine["decide"]>>,
): Route {
	const target = input.declinable;
	if (!certain(answers.directed_to_bot)) return { mode: "observe" };
	if (
		!target ||
		!answers.relation ||
		answers.relation.confidence < 0.95 ||
		answers.schedule_read.noul >= 0.5 ||
		(answers.improvement_request?.noul ?? 0) >= 0.5 ||
		answers.intent?.choice !== "other" ||
		answers.intent.confidence < 0.9 ||
		input.pending ||
		input.investigation
	)
		return {
			mode: "respond",
			approval: true,
			clarification: "どの提案を見送りますか？ そのメッセージの「今回は不要」を選べます。",
		};
	return {
		mode: "respond",
		directed: true,
		continued: true,
		thread: target.thread,
		declineButton: target.button,
	};
}

function validGap(input: RoutingInput, choice: string): choice is NonNullable<Route["replyGap"]> {
	if (input.quotedThread) return choice === "topic";
	return choice === "context" || choice === "initiative";
}
type Answers = Awaited<ReturnType<DecisionEngine["decide"]>>;

function observedTopic(input: RoutingInput, thread: Answers["thread"]) {
	const match = matchThread(input, thread);
	return "thread" in match ? { thread: match.thread } : {};
}
function passiveRoute(input: RoutingInput, answers: Answers): Route {
	const {
		thread,
		should_participate: suggest,
		should_propose_job: propose,
		schedule_read: read,
	} = answers;
	if (input.pending) return { mode: "observe" };
	const match = matchThread(input, thread);
	if (worthwhile(propose, read)) return { mode: "suggest", proposeJob: true, ...match };
	if (certain(suggest)) return { mode: "suggest", ...match };
	if (thread.choice === "new" && thread.confidence >= topicThreshold)
		return { mode: "observe", start: true };
	return { mode: "observe", ...match };
}
function investigationRoute(
	input: RoutingInput,
	response: Route,
	intent?: { choice: string; confidence: number },
	relation?: { choice: string; confidence: number },
): Route {
	if (input.previous && input.quotedThread && relation?.choice === "collection")
		return quotedNotice(response, input.quotedThread, relation);
	const anchor = input.quotedThread ? { thread: input.quotedThread } : {};
	if (response.intent) return { ...response, ...anchor };
	return intent?.choice === "investigate" && intent.confidence >= 0.9
		? {
				mode: "respond",
				improvement: "investigate",
				...(input.previous ? { continued: true } : {}),
				...anchor,
			}
		: { mode: "read", ...anchor };
}
function responseRoute(
	improvement?: { noul: number; confidence: number },
	intent?: { choice: string; confidence: number },
): Route {
	if (improvement && certain(improvement)) return { mode: "respond", improvement: "consult" };
	const feedback = improvement && certain(improvement, 0.6, 0.6);
	const choice = confirmedIntent(intent);
	// Resolve uncertain feedback only with local reads or confirmed settings.
	if (
		feedback &&
		(!choice || !["remember", "preferences", "spending", "household", "memories"].includes(choice))
	)
		return { mode: "respond", improvement: "ask" };
	if (!choice) return { mode: "respond" };
	return {
		mode: ["preferences", "remember", "forget", "once", "read_link"].includes(choice)
			? "respond"
			: "read",
		intent: choice,
		...(feedback ? { tentative: true as const } : {}),
	};
}
function confirmedIntent(intent: Answers["intent"]) {
	if (!intent || !(intent.confidence >= 0.9)) return;
	return Object.keys(intentCriteria).find(
		(key): key is NonNullable<Route["intent"]> =>
			key !== "other" && key !== "investigate" && key in commands && key === intent.choice,
	);
}

function matchThread(
	input: RoutingInput,
	thread: { choice: string; confidence: number },
	missing?: { noul: number; confidence: number },
) {
	const lookup = missing && certain(missing, 0.7, 0.7) ? { lookup: true } : {};
	if (thread.confidence < topicThreshold) return lookup;
	if (thread.choice === "search") return { lookup: true };
	const photo = input.photos?.find((_, i) => thread.choice === `p${i}`);
	if (photo) return { photo: photo.id };
	const candidate = input.candidates.find((_, i) => thread.choice === `t${i}`);
	if (!candidate) return lookup;
	return {
		thread: candidate.id,
		...lookup,
		...(candidate.originals ? { originals: candidate.originals } : {}),
	};
}
function fallbackRoute(passive: boolean): Route {
	return { mode: passive ? "observe" : "respond" };
}

function answerHint(improvement: boolean, choice: string, response: Route) {
	if (!improvement && choice === "answer" && response.intent === "preferences")
		return { intent: "preferences" as const };
	return !improvement && choice === "answer" && response.intent === "once"
		? { intent: "once" as const }
		: {};
}
export function relationRoute(
	input: RoutingInput,
	relation?: { choice: string; confidence: number },
	response: Route = { mode: "respond" },
): Route | undefined {
	const choice = relation && relation.confidence >= 0.9 ? relation.choice : "";
	const previous = ["departure", "relative", "continuation", "collection"].includes(choice)
		? input.previous
		: undefined;
	if (choice === "independent") return;
	if (input.pending?.improvement && choice === "withdraw")
		return {
			mode: "respond",
			thread: input.pending.thread,
			answered: true,
			improvement: "withdraw",
		};
	if (input.pending && (choice === "answer" || choice === "history"))
		return {
			mode: choice === "history" ? "read" : "respond",
			...answerHint(input.pending.improvement, choice, response),
			thread: input.pending.thread,
			answered: true,
		};
	if (input.pending && (input.pending.improvement || !previous)) return { mode: "observe" };
	if (!previous) return;
	return continuedRoute(input.recent, previous, choice, response);
}
function continuedRoute(
	recent: ConversationMessage[],
	thread: string,
	choice: string,
	response: Route,
): Route | undefined {
	const prior = recent.at(-2);
	const latest = recent.at(-1);
	if (!prior || !latest) return;
	return {
		...response,
		thread,
		approval: true,
		continued: true,
		...(choice === "collection" ? { collection: true } : {}),
		clarification: clarification(latest.text, prior.text, choice),
	};
}

function blocksReview(input: RoutingInput) {
	return (
		input.quotedThread ||
		(input.pending &&
			(!input.pending.latest ||
				input.pending.improvement ||
				input.pending.thread !== input.previous))
	);
}
// Only the server-verified, same-speaker exchange can scope a monthly follow-up.
function monthlyContext(input: RoutingInput) {
	if (!input.previous || blocksReview(input) || input.hasQuote) return false;
	const exchange = precedingExchange(input.recent);
	return !!exchange && !!input.priorMonthly;
}
function clarifyTopic(
	clarification = "どの相談の続きでしょうか？ 話題か対象の月だけ教えてください。",
): Route {
	return {
		mode: "respond",
		approval: true,
		asksTarget: true,
		clarification,
	};
}
function quotedNotice(
	response: Route,
	thread: string,
	relation?: { choice: string; confidence: number },
): Route {
	if (relation && relation.confidence >= 0.9) {
		if (relation.choice === "independent") return { ...response, approval: true };
		if (relation.choice === "collection")
			return { ...response, thread, continued: true, approval: true, collection: true };
		if (relation.choice === "continuation")
			return { ...response, thread, continued: true, approval: true };
	}
	return {
		mode: "respond",
		approval: true,
		clarification: "引用した通知の件ですか？ それとも別の話題ですか？",
	};
}
