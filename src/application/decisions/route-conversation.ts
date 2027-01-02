import { inventory } from "../agent/verified-reply";
import { contextSize } from "../conversation/build-context";
import { clarification, precedingExchange } from "../conversation/continuation";
import type { ConversationMessage, ConversationMode } from "../conversation/conversation";
import type { DecisionEngine, DecisionRequest } from "../ports/decision-engine";
import {
	evidenceQuestion,
	externalQuestion,
	intentCriteria,
	relationQuestion,
	replyQualityQuestion,
	replyRecipient,
	routingQuestions,
	suggestionRelation,
} from "../prompts/decisions";
import {
	type RoutingInput,
	deliveredPair,
	routingContext,
	sharedAnswer,
	sharedDiscussion,
} from "./routing-context";

export type { RoutingInput, ThreadCandidate } from "./routing-context";
const topicThreshold = 0.8;
export type Route = {
	mode: ConversationMode;
	separate?: true;
	tentative?: true;
	correction?: true;
	external?: keyof typeof externalQuestion.criteria | "unknown" | "review" | "reuse_only";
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

function addressedExchange(input: RoutingInput) {
	if (
		!input.previous ||
		input.hasQuote ||
		input.quotedBot ||
		input.investigation ||
		(blocksReview(input) &&
			!(
				input.pending?.explained &&
				!input.pending.improvement &&
				input.pending.thread === input.previous
			))
	)
		return;
	return deliveredPair(input);
}
function reviewable(input: RoutingInput) {
	if (
		((input.hasQuote || input.quotedBot) && !input.quotedThread) ||
		input.investigation ||
		input.pending
	)
		return false;
	return !!deliveredPair(input);
}

export function decisionRequest(input: RoutingInput): DecisionRequest {
	const { candidates, photos = [], pending, previous } = input;
	const criteria: Record<string, string> = {
		search: "過去の話を指すが、根拠の発言が足りない。原文を検索",
		new: "新規の話題",
		unrelated: "無関係・判別不能",
	};
	photos.forEach((photo, i) => {
		criteria[`p${i}`] = `画像を再確認 ${new Date(photo.at).toISOString()}`;
	});
	candidates.forEach((_, i) => {
		const topic = candidates[i];
		const result = topic?.resume;
		const purpose = result
			? [result.purpose, result.month, result.gap].filter(Boolean).join(" ")
			: "";
		criteria[`t${i}`] = `threadsのt${i}の続き ${purpose}`.trim();
	});
	criteria.ambiguous = "複数の相談が同程度に当てはまり、対象を一つに絞れない";
	const questions: DecisionRequest["questions"] = {
		directed_to_bot:
			input.passive && (addressedExchange(input) || !!sharedAnswer(input))
				? replyRecipient
				: { type: "noul", instructions: routingQuestions.directed_to_bot },
		evidence: evidenceQuestion,
		external: externalQuestion,
		...(reviewable(input) ? { reply_quality: replyQualityQuestion } : {}),
		...(input.declinable
			? { relation: suggestionRelation }
			: pending || previous
				? { relation: relationQuestion }
				: {}),
		should_participate: { type: "noul", instructions: routingQuestions.should_participate },
		improvement_request: { type: "noul", instructions: routingQuestions.improvement_request },
		should_propose_job: { type: "noul", instructions: routingQuestions.should_propose_job },
		intent: {
			type: "choice",
			instructions: routingQuestions.intent,
			criteria: intentCriteria,
		},
		schedule_read: { type: "noul", instructions: routingQuestions.schedule_read },
		needs_history: { type: "noul", instructions: routingQuestions.needs_history },
		thread: { type: "choice", instructions: routingQuestions.thread, criteria },
	};
	const limit = 19900 - contextSize(JSON.stringify(questions));
	return { questions, input: routingContext(input, monthlyContext(input), limit) };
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
function finishDecision(input: RoutingInput, request: DecisionRequest, answers: Answers): Route {
	if (JSON.parse(request.input).truncated)
		return {
			mode: input.passive && !certain(answers.directed_to_bot) ? "observe" : "read",
			approval: true,
			external: "unknown",
		};
	if (input.declinable && answers.relation?.choice === "dismiss_suggestion")
		return declineSuggestion(input, answers);
	const relation = answers.relation;
	const correction =
		relation?.choice === "correction" && relation.confidence >= 0.9 && !input.pending;
	const resolved = correction
		? { ...answers, relation: { choice: "continuation", confidence: relation.confidence } }
		: answers;
	const route = constrain(
		reviewedRoute(input, resolved, !!request.questions.reply_quality),
		answers,
	);
	if (
		route.mode === "read" &&
		correction &&
		route.thread &&
		route.thread === input.previous &&
		!input.hasQuote
	)
		route.correction = true;
	if (
		route.thread &&
		!route.continued &&
		relation?.choice === "independent" &&
		relation.confidence >= 0.9
	)
		route.separate = true;
	return route;
}
function constrain(route: Route, answers: Answers) {
	// A history hint can prompt a local check. It cannot choose the topic or authorise a search.
	if (answers.thread.choice === "search") route.refersBack = true;
	const policy = answers.external;
	// A source restriction still applies when we did not select a specific read.
	if (route.mode === "observe") return route;
	if (
		route.need === "local" ||
		policy?.choice === "local" ||
		evidenceChoice(answers.evidence) === "local"
	)
		route.external = "local";
	else if (policy) route.external = externalPolicy(policy);
	return route;
}

function externalPolicy(policy: Answers["external"]) {
	if (!policy) return "unknown";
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

function evidenceChoice(evidence: Answers["evidence"]) {
	if (!evidence || !(evidence.confidence >= 0.9)) return;
	return Object.keys(evidenceQuestion.criteria).find(
		(k): k is NonNullable<Route["need"]> => k !== "none" && k === evidence.choice,
	);
}

// Recipient decides whether to answer. Once accepted, evidence and topic resolution
// are shared. A conversational reply alone never grants authority to make changes.
function reviewedRoute(input: RoutingInput, answers: Answers, review: boolean): Route {
	const direct = answers.directed_to_bot;
	if (input.passive && (direct.choice === "family" || direct.choice === "unclear"))
		return { mode: "observe", ...observedTopic(input, answers.thread) };
	// An intervening reply can establish a group read, never answer a pending
	// question or turn someone else's answer into permission to act.
	if (input.pending && sharedAnswer(input)) return afterInterruption(input, answers);
	if (input.passive && !certain(direct, 0.6, 0.6)) return passiveRoute(input, answers);
	const independent = answers.thread.choice === "new" && answers.thread.confidence >= 0.9;
	const readOnly = input.passive && (!certain(direct) || (!independent && !!sharedAnswer(input)));
	if (readOnly && input.pending && !addressedExchange(input)) return { mode: "observe" };
	const route = acceptedRoute(input, answers, readOnly);
	const gap = answers.reply_quality;
	if (
		review &&
		gap &&
		gap.confidence >= 0.95 &&
		validGap(input, gap.choice) &&
		route.thread &&
		!route.improvement
	)
		route.replyGap = gap.choice;
	return route;
}

function afterInterruption(input: RoutingInput, answers: Answers): Route {
	if (
		answers.directed_to_bot.choice === "assistant" &&
		certain(answers.directed_to_bot) &&
		answers.thread.choice === "new" &&
		answers.thread.confidence >= 0.9 &&
		independent(answers.relation)
	)
		return acceptedRoute(withoutExchange(input), answers, false);
	return returningParticipant(input, answers) ?? { mode: "observe" };
}

function acceptedRoute(input: RoutingInput, answers: Answers, readOnly: boolean): Route {
	const response = responseRoute(
		answers.schedule_read,
		answers.improvement_request,
		answers.intent,
	);
	const context = activeExchange(input, answers);
	const { pending: _pending, ...unanswered } = context;
	let route =
		targetReply(context, response) ??
		(readOnly
			? resolveRequest(unanswered, answers, readRequest(response))
			: resolveRequest(context, answers, response));
	if (input.passive && certain(answers.should_participate)) {
		const { improvement: _ignored, ...proposal } = route;
		route = { ...proposal, approval: true };
	}
	const need = evidenceChoice(answers.evidence);
	if (need) route.need = need;
	if (need === "consult" || need === "previous_result") route = consultation(route);
	if (readOnly) return { ...route, mode: "read", approval: true, directed: true };
	return input.passive ? { ...route, directed: true } : route;
}
// A stale clarification must not replace a different selected topic,
// even when the relation and topic decisions disagree.
function activeExchange(input: RoutingInput, answers: Answers): RoutingInput {
	if (!input.pending?.target || !differentTopic(input, answers)) return input;
	return withoutExchange(input);
}
function withoutExchange(input: RoutingInput) {
	const {
		pending: _pending,
		previous: _previous,
		priorMonthly: _monthly,
		previousSource: _source,
		...rest
	} = input;
	return rest;
}
function differentTopic(input: RoutingInput, answers: Answers) {
	if (independent(answers.relation)) return true;
	if (answers.thread.confidence < 0.9) return false;
	const selected = matchThread(input, answers.thread);
	return (
		answers.thread.choice === "new" ||
		("thread" in selected && selected.thread !== input.pending?.thread)
	);
}
// A question asking for the missing target is not an approval or a new task.
// The reply goes back to the request that prompted the question, never to a
// guessed older thread. Only the verified recipient's read tools are available.
function targetReply(input: RoutingInput, response: Route): Route | undefined {
	const pending = input.pending;
	if (!pending?.target || !pending.latest || pending.improvement || !addressedExchange(input))
		return;
	if (response.improvement || (response.intent && response.mode !== "read")) return;
	return {
		...readRequest(response),
		mode: "read",
		thread: pending.thread,
		continued: true,
		answered: true,
		approval: true,
		tentative: true,
	};
}
function consultation(route: Route): Route {
	// Intent and evidence are independent. Do not offer a mutation or accept
	// pending approval when the same decision described a hypothetical question.
	if (route.improvement || (route.intent && route.mode === "respond") || route.intent === "finish")
		return {
			mode: "respond",
			approval: true,
			clarification:
				"今は試算や説明だけでよいですか？ 実際に変更する場合は、対象と変更内容を確認します。",
		};
	// A forecast is a question about a changed assumption, not a request
	// for the unchanged one-month report.
	if (route.need === "consult" && monthlyIntent(route)) {
		const { intent: _intent, ...plan } = route;
		return { ...plan, mode: "read" };
	}
	return { ...route, mode: "read" };
}

// A verified read in a different topic can supply the object of the
// request. It cannot change its recipient, execute an action or accept a pending choice.
function resumeRequest(input: RoutingInput, a: Answers, r: Route): Route | undefined {
	if (
		input.hasQuote ||
		input.pending ||
		r.improvement ||
		(r.intent && r.mode !== "read") ||
		certain(a.schedule_read)
	)
		return;
	const latest = input.recent.at(-1);
	if (!latest || latest.speaker === "unknown" || a.thread.choice === "ambiguous") return;
	const match = matchThread(input, a.thread);
	const selected =
		"thread" in match ? input.candidates.find((c) => c.id === match.thread) : undefined;
	if (
		selected &&
		selected.id === input.previous &&
		selected.resume?.goal.speaker === latest.speaker
	) {
		const prior = resumeAfterFailure(a, r, selected) ?? refreshDelivered(input, a, r, selected);
		if (prior) return prior;
	}
	const eligible = input.candidates.filter(
		(c) =>
			c.resume?.kind &&
			c.resume.goal.speaker === latest.speaker &&
			c.matchesTarget !== false &&
			refersTo(c.resume.kind, a, r),
	);
	const chosen = eligible.find((c) => c === selected);
	const point =
		chosen ?? (eligible.length === 1 && !input.moreCandidates ? eligible[0] : undefined);
	if (!point?.resume?.kind) return;
	return resumeRead(input, a, r, point, !!chosen, point.resume.kind);
}
// Agreement on the thread and a reference to the delivered result can
// identify a safe local lookup even if the kind of follow-up is unclear.
function refreshDelivered(
	input: RoutingInput,
	a: Answers,
	r: Route,
	point: RoutingInput["candidates"][number],
): Route | undefined {
	if (
		r.intent ||
		point.matchesTarget === false ||
		point.resume?.gap ||
		point.resume?.kind !== input.previousSource ||
		!deliveredPair(input)
	)
		return;
	if (
		a.thread.confidence < 0.9 ||
		a.relation?.choice !== "continuation" ||
		a.evidence?.choice !== "previous_result" ||
		!(a.evidence.confidence >= 0.6 && a.evidence.confidence < 0.9) ||
		!compatiblePriorGoal(a) ||
		(a.intent && a.intent.choice !== "other")
	)
		return;
	const need = resumeNeed(input.previousSource ?? "");
	if (need)
		return {
			thread: point.id,
			continued: true,
			mode: "read",
			approval: true,
			tentative: true,
			need,
			advice: true,
		};
}
// The speaker repeated a verified condition of the failed read and Decisions
// linked it to that very request. Resolve only with local evidence. A new
// explicit read, comparison or simulation always takes precedence.
function resumeAfterFailure(
	a: Answers,
	r: Route,
	point: RoutingInput["candidates"][number],
): Route | undefined {
	if (!point.matchesTarget || point.resume?.gap !== "read" || r.intent || !a.relation) return;
	if (a.intent && a.intent.choice !== "other" && a.intent.confidence >= 0.9) return;
	if (
		!["continuation", "correction"].includes(a.relation.choice) ||
		!(a.relation.confidence >= 0.6 || a.thread.confidence >= 0.9) ||
		(a.needs_history && certain(a.needs_history, 0.7, 0.7)) ||
		(a.evidence && a.evidence.choice !== "none" && a.evidence.confidence >= 0.9)
	)
		return;
	const need = resumeNeed(point.resume.kind ?? "");
	if (need)
		return {
			mode: "read",
			approval: true,
			continued: true,
			tentative: true,
			thread: point.id,
			need,
			advice: true,
		};
}
function resumeNeed(kind: string) {
	return inventory(kind) ?? (kind === "spending" ? ("resume_analysis" as const) : undefined);
}
function resumeRead(
	input: RoutingInput,
	a: Answers,
	r: Route,
	point: RoutingInput["candidates"][number],
	chosen: boolean,
	kind: string,
): Route | undefined {
	const direct = (r.intent ?? inventory(evidenceChoice(a.evidence) ?? "")) === kind;
	const confirmed = !sharedAnswer(input) && confirmedExchange(input, a, point.id, kind, chosen);
	const link = {
		thread: point.id,
		continued: true,
		approval: true,
		...(confirmed ? {} : { tentative: true as const }),
	};
	if (direct && canUsePoint(input, a, point, chosen))
		return {
			...r,
			...link,
			...priorExplanation(input, a, point, chosen),
			spendingDetail: monthlyIntent(r) && a.relation?.choice !== "continuation",
		};
	if (!chosen && (a.thread.choice === "search" || a.thread.confidence >= topicThreshold)) return;
	const need = resumeNeed(kind);
	if (!need) return;
	if (pointsBack(a, need)) return { ...link, mode: "read", advice: true, need };
	if (chosen && refersToVerifiedRead(input, a, point))
		return { ...link, mode: "read", advice: true, need, tentative: true };
}
// When the family comes back to a proposal, its source and the reason
// for the proposal are both relevant. An explicit new read takes precedence.
function priorExplanation(
	input: RoutingInput,
	a: Answers,
	point: RoutingInput["candidates"][number],
	chosen: boolean,
) {
	if (a.relation?.choice === "advice") return { advice: true as const };
	if (
		!chosen ||
		!input.previous ||
		input.previous === point.id ||
		point.matchesTarget !== undefined
	)
		return;
	const prior = point.resume;
	if (!prior || prior.gap || !proposalPurpose(prior.purpose)) return;
	if (
		a.relation?.choice === "continuation" &&
		pointsBack(a, resumeNeed(prior.kind ?? "")) &&
		compatiblePriorGoal(a)
	) {
		// The link is provisional. Only refresh the verified internal source.
		return { need: "previous_result" as const, tentative: true as const };
	}
}
function proposalPurpose(purpose: string) {
	return ["analysis", "resume_analysis", "local", "advice"].includes(purpose);
}
// Decisions identified both the same task and its source, but the exact
// form of the request is uncertain. Refresh just that source before answering.
function refersToVerifiedRead(
	input: RoutingInput,
	a: Answers,
	point: RoutingInput["candidates"][number],
) {
	if (
		input.previous !== point.id ||
		input.previousSource !== point.resume?.kind ||
		point.resume?.gap ||
		!deliveredPair(input)
	)
		return false;
	if (
		!a.relation ||
		a.relation.confidence >= 0.9 ||
		!corroboratedRead(a, point.resume?.kind) ||
		!compatiblePriorGoal(a) ||
		(a.intent && a.intent.confidence >= 0.9 && a.intent.choice !== "other") ||
		(a.evidence && a.evidence.confidence >= 0.9)
	)
		return false;
	return ["advice", "spending_detail"].includes(a.relation.choice);
}
function corroboratedRead(a: Answers, kind: string | null | undefined) {
	if (a.relation && a.relation.confidence >= 0.6) return true;
	const source = resumeNeed(kind ?? "");
	return !!source && a.thread.confidence >= 0.9 && a.evidence?.choice === source;
}
function confirmedExchange(
	input: RoutingInput,
	a: Answers,
	id: string,
	kind: string,
	chosen: boolean,
) {
	if (chosen) return true;
	return (
		input.previous === id &&
		input.previousSource === kind &&
		!!deliveredPair(input) &&
		!!a.relation &&
		a.relation.confidence >= 0.9 &&
		["advice", "spending_detail", "continuation"].includes(a.relation.choice) &&
		a.thread.choice !== "new" &&
		a.thread.choice !== "search"
	);
}
// Topic and requested source can agree even when the exact follow-up
// (detail vs explanation) is unclear. Bind only a read, never an operation.
function matchingRead(input: RoutingInput, a: Answers, point: RoutingInput["candidates"][number]) {
	// An explanation can have a verified basis without re-reading it.
	const source = point.resume?.kind;
	if (!source || point.resume?.gap || (input.previousSource && input.previousSource !== source))
		return false;
	if (!deliveredPair(input) || !a.relation || a.relation.confidence >= 0.9) return false;
	if (!["spending_detail", "continuation"].includes(a.relation.choice)) return false;
	if (a.needs_history && certain(a.needs_history, 0.7, 0.7)) return false;
	if (a.evidence && a.evidence.confidence >= 0.9 && !sameRead(input, a.evidence, source))
		return false;
	return a.intent?.choice === source && a.intent.confidence >= 0.9;
}
function sameRead(input: RoutingInput, evidence: NonNullable<Answers["evidence"]>, source: string) {
	if (previousNeed(input, evidence)) return true;
	return source === "spending"
		? ["card", "analysis", "local"].includes(evidence.choice)
		: source === evidence.choice;
}
function independent(relation: Answers["relation"]) {
	return relation?.choice === "independent" && relation.confidence >= 0.9;
}
function canUsePoint(
	input: RoutingInput,
	answers: Answers,
	point: RoutingInput["candidates"][number],
	chosen: boolean,
) {
	const { thread, relation } = answers;
	if (independent(relation)) return false;
	if (!chosen && thread.confidence >= topicThreshold && thread.choice !== "new") return false;
	if (point.id === input.previous) {
		if (point.resume?.gap === "read")
			return point.matchesTarget === true || (chosen && !point.resume.month);
		return chosen && matchingRead(input, answers, point);
	}
	if (chosen) return true;
	if (["ambiguous", "search"].includes(thread.choice) || thread.confidence >= topicThreshold)
		return false;
	// A unique previous source and an explicit read can corroborate a topic
	// after an interruption. No action or external permission is inherited.
	const agrees =
		thread.confidence >= 0.6 &&
		input.candidates.find((_, i) => thread.choice === `t${i}`) === point;
	return (
		!!relation &&
		["continuation", "advice", "spending_detail"].includes(relation.choice) &&
		relation.confidence >= (agrees ? 0.6 : 0.8)
	);
}
function pointsBack({ relation, evidence }: Answers, need: Route["need"]) {
	if (
		!relation ||
		relation.confidence < 0.6 ||
		!evidence ||
		evidence.confidence < 0.6 ||
		evidence.confidence >= 0.9
	)
		return false;
	return (
		["advice", "continuation", "spending_detail"].includes(relation.choice) &&
		(evidence.choice === "previous_result" || evidence.choice === need)
	);
}
function refersTo(kind: string, a: Answers, response: Route) {
	if (response.intent) return response.intent === kind;
	if (inventory(kind))
		return a.evidence?.choice === kind || a.evidence?.choice === "previous_result";
	if (kind !== "spending") return false;
	return (
		a.intent?.choice === kind ||
		a.evidence?.choice === "resume_analysis" ||
		a.relation?.choice === "spending_detail"
	);
}
// A provisional link only carries context for a read. The two model choices
// must agree with the same speaker's immediately preceding delivered answer.
function provisionalRead(input: RoutingInput, a: Answers, r: Route): Route | undefined {
	const point = input.candidates.find((_, i) => a.thread.choice === `t${i}`);
	const pair = addressedExchange(input);
	if (
		!pair ||
		input.pending?.target ||
		point?.id !== input.previous ||
		point?.resume?.goal.speaker !== pair.latest.speaker ||
		point.matchesTarget === false
	)
		return;
	if (r.intent || r.improvement || certain(a.schedule_read) || !weakLink(a, !!input.pending))
		return;
	return (
		resumeAfterFailure(a, r, point) ?? {
			mode: "read",
			approval: true,
			thread: point.id,
			continued: true,
			// Explanations do not consume the outstanding question or its buttons.
			tentative: true,
		}
	);
}
function weakLink(a: Answers, pending: boolean) {
	if (
		!(a.thread.confidence >= 0.6 && (pending || a.thread.confidence < topicThreshold)) ||
		!a.relation ||
		!(a.relation.confidence >= 0.6)
	)
		return false;
	if (a.needs_history && certain(a.needs_history, 0.7, 0.7)) return false;
	if (a.evidence && a.evidence.confidence >= 0.9) return false;
	return ["advice", "spending_detail", "continuation", "correction"].includes(a.relation.choice);
}
function resolveRequest(input: RoutingInput, answers: Answers, response: Route): Route {
	if (input.investigation && !input.passive)
		return investigationRoute(input, response, answers.intent, answers.relation);
	const intent = resumeRequest(input, answers, response);
	if (intent) return intent;
	const linked = relatedTopic(input, answers, response);
	if (linked && linked.mode !== "observe") return linked;
	if (input.quotedThread && !input.passive) return { ...response, thread: input.quotedThread };
	const read = provisionalRead(input, answers, response);
	if (read) return read;
	if (linked?.mode === "observe" && input.pending)
		return clarifyTopic("進めていた相談の続きですか？ 今回の用件だけ教えてください。");
	return { ...response, ...matchThread(input, answers.thread, answers.needs_history) };
}

function observedTopic(input: RoutingInput, thread: Answers["thread"]) {
	const match = matchThread(input, thread);
	return "thread" in match ? { thread: match.thread } : {};
}
// Keep only non-mutating shortcuts. A one-off reminder hint is also used to
// correct false success claims, but cannot issue a command in read mode.
function readRequest(response: Route): Route {
	switch (response.intent) {
		case "spending":
		case "household":
		case "memories":
		case "tools":
		case "schedule_tools":
		case "leave_home":
		case "read_link":
		case "once":
			return response;
		default:
			return { mode: response.mode };
	}
}
// A recipient choice may be corroborated by the actual delivered answer in
// the selected topic. This only admits a read, never an operation or consent.
function followsAnswer(input: RoutingInput, { directed_to_bot, relation, thread }: Answers) {
	if (directed_to_bot.choice !== "assistant" || !(directed_to_bot.confidence >= 0.5) || !relation)
		return;
	const pair = addressedExchange(input);
	const point = input.candidates.find((_, i) => thread.choice === `t${i}`);
	if (!pair || !point || point.id !== input.previous || point.matchesTarget === false) return;
	const linked = ["continuation", "advice", "spending_detail"].includes(relation.choice);
	if (linked && relation.confidence >= 0.6 && thread.confidence >= topicThreshold) return point.id;
	if (!linked && !(relation.choice === "unclear" && relation.confidence < 0.9)) return;
	if (
		thread.confidence >= 0.6 &&
		point.messages.some((m) => m.role === "assistant" && m.id === pair.reply.id)
	)
		return point.id;
}
// A group answer may have intervened in the speaker's own exchange.
// Both delivered replies must be in the selected topic; this never supplies
// another person's approval, read target or external search permission.
function returningParticipant(input: RoutingInput, a: Answers): Route | undefined {
	const recipient = a.directed_to_bot;
	if (
		recipient.choice !== "assistant" ||
		!(recipient.confidence >= 0.5) ||
		!(a.thread.confidence >= 0.9) ||
		independent(a.relation)
	)
		return;
	const point = input.candidates.find((_, i) => a.thread.choice === `t${i}`);
	if (
		!point ||
		(input.pending &&
			(input.pending.thread !== point.id ||
				a.relation?.choice !== "continuation" ||
				!(a.relation.confidence >= 0.9)))
	)
		return;
	const shared = sharedAnswer(input);
	if (!shared || sharedDiscussion(input, point.id) !== shared) return;
	return { mode: "read", approval: true, directed: true, thread: point.id, tentative: true };
}
function passiveRoute(input: RoutingInput, answers: Answers): Route {
	const {
		thread,
		should_participate: suggest,
		should_propose_job: propose,
		schedule_read: read,
	} = answers;
	if (input.pending) return { mode: "observe" };
	const topic = followsAnswer(input, answers);
	if (topic)
		return { mode: "read", approval: true, thread: topic, directed: true, continued: true };
	const groupRead = returningParticipant(input, answers);
	if (groupRead) return groupRead;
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
	read: { noul: number; confidence: number },
	improvement?: { noul: number; confidence: number },
	intent?: { choice: string; confidence: number },
): Route {
	if (certain(read)) return { mode: "read" };
	if (improvement && certain(improvement, 0.6, 0.6))
		return { mode: "respond", improvement: certain(improvement) ? "consult" : "ask" };
	if (intent && intent.confidence >= 0.9) {
		const choice = Object.keys(intentCriteria).find(
			(key): key is NonNullable<Route["intent"]> =>
				key !== "other" && key !== "investigate" && key === intent.choice,
		);
		if (choice)
			return {
				mode: ["preferences", "remember", "forget", "once", "read_link"].includes(choice)
					? "respond"
					: "read",
				intent: choice,
			};
	}
	return { mode: "respond" };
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
// Use the same link for advice, a more detailed read and an ordinary continuation.
// Relation identifies what the user is doing. Source validation remains in the planner.
function continuedRead(input: RoutingInput, answers: Answers, response: Route): Route | undefined {
	const { relation, intent } = answers;
	if (!input.previous || response.improvement || !relation || !(relation.confidence >= 0.9)) return;
	const link = {
		thread: input.previous,
		continued: true,
		approval: true,
		...(input.pending ? { answered: true } : {}),
	};
	if (relation.choice === "advice") {
		if (!canAdvise(input, answers, response)) return;
		return {
			...link,
			mode: "read",
			advice: true,
			...(response.intent ? { intent: response.intent } : {}),
		};
	}
	if (
		!monthlyContext(input) ||
		certain(answers.schedule_read) ||
		!intent ||
		!(intent.confidence >= 0.9)
	)
		return;
	return monthlyFollowup(link, relation.choice, intent.choice);
}
function monthlyFollowup(
	link: Omit<Route, "mode">,
	relation: string,
	intent: string,
): Route | undefined {
	if (!["other", "spending"].includes(intent)) return;
	if (
		!["spending_detail", "continuation", "history"].includes(relation) &&
		!(link.answered && relation === "answer")
	)
		return;
	const read = relation === "spending_detail" || intent === "spending";
	return {
		...link,
		mode: read || relation === "history" ? "read" : "respond",
		...(read ? { intent: "spending" as const } : {}),
		spendingDetail: !!link.answered || relation !== "continuation" || !read,
	};
}
function linkedAsset(
	input: RoutingInput,
	linked: Route | undefined,
	response: Route,
): Route | undefined {
	if (linked && monthlyIntent(response)) {
		if (input.pending && !input.pending.improvement) {
			if (linked.mode === "observe")
				return clarifyTopic("どの月の家計やカード利用を確認しましょうか？");
			return { ...linked, ...response };
		}
	}
}
function previousNeed(input: RoutingInput, evidence?: { choice: string; confidence: number }) {
	if (!evidence || !(evidence.confidence >= 0.9)) return;
	const { choice } = evidence;
	if (choice === "previous_result") return choice;
	if (input.priorMonthly && (choice === "resume_analysis" || choice === "resume_card"))
		return choice;
}
// Reuse the single verified result when Decisions requests advice within that same topic.
// A confident competing evidence choice takes priority.
function repeatedRead(input: RoutingInput, answers: Answers) {
	const { relation, intent, evidence, thread } = answers;
	if (!input.passive || !input.previousSource || thread.choice === "new") return;
	if (!relation || !(relation.confidence >= 0.9)) return;
	if (evidence && evidence.confidence >= 0.9) {
		if (
			relation.choice === "continuation" &&
			evidence.choice === input.previousSource &&
			inventory(evidence.choice)
		)
			return "previous_result";
		return;
	}
	if (
		relation.choice === "advice" &&
		observedTopic(input, thread).thread === input.previous &&
		compatiblePriorGoal(answers)
	)
		return "previous_result";
	if (
		input.priorMonthly &&
		relation.choice === "spending_detail" &&
		intent?.choice === "spending" &&
		intent.confidence >= 0.9 &&
		intent.choice === input.previousSource
	)
		return "resume_card";
}
// The speaker can add information to an active explanation. Resolve the
// source from the verified delivery, never from the topic label alone.
function supplement(input: RoutingInput, a: Answers) {
	if (
		!input.previous ||
		!input.previousSource ||
		a.intent?.choice !== "other" ||
		!compatiblePriorGoal(a) ||
		a.relation?.choice !== "continuation" ||
		!(a.relation.confidence >= 0.9)
	)
		return;
	if (observedTopic(input, a.thread).thread !== input.previous) return;
	const point = input.candidates.find((c) => c.id === input.previous)?.resume;
	if (
		!point ||
		point.gap ||
		point.kind !== input.previousSource ||
		point.goal.speaker !== input.recent.at(-1)?.speaker
	)
		return;
	if (proposalPurpose(point.purpose)) return "previous_result" as const;
}
function compatiblePriorGoal(answers: Answers) {
	if (!answers.evidence || !Object.hasOwn(evidenceQuestion.criteria, answers.evidence.choice))
		return false;
	if (answers.needs_history && certain(answers.needs_history, 0.7, 0.7)) return false;
	return (
		!answers.intent ||
		answers.intent.confidence < 0.9 ||
		["other", "spending"].includes(answers.intent.choice)
	);
}
function conflictingTopic(
	input: RoutingInput,
	answers: Awaited<ReturnType<DecisionEngine["decide"]>>,
) {
	const { thread, relation } = answers;
	if (independent(relation)) return true;
	if (thread.choice === "ambiguous" || certain(answers.schedule_read)) return true;
	const match = matchThread(input, thread);
	return "thread" in match && match.thread && match.thread !== input.previous;
}
// A verified reply supplies the topic when Decisions confidently requests the previous
// result but cannot independently name the topic. Explicit and conflicting topics win.
function verifiedContinuation(
	input: RoutingInput,
	answers: Awaited<ReturnType<DecisionEngine["decide"]>>,
	response: Route,
): Route | undefined {
	if (!input.previous || input.hasQuote || !reviewable(input) || response.improvement) return;
	if (response.intent && response.intent !== "spending") return;
	if (response.intent && input.previousSource && response.intent !== input.previousSource) return;
	const need =
		previousNeed(input, answers.evidence) ??
		repeatedRead(input, answers) ??
		supplement(input, answers);
	if (!need || conflictingTopic(input, answers)) return;
	return {
		...response,
		mode: "read",
		directed: true,
		need,
		thread: input.previous,
		continued: true,
		approval: true,
	};
}
function resolveFollowup(
	input: RoutingInput,
	answers: Awaited<ReturnType<DecisionEngine["decide"]>>,
	response: Route,
): Route | undefined {
	const followup = continuedRead(input, answers, response);
	if (followup) return followup;
	if (
		input.pending &&
		monthlyContext(input) &&
		(!answers.relation ||
			answers.relation.confidence < 0.9 ||
			answers.relation.choice === "unclear") &&
		!response.improvement &&
		!response.intent &&
		response.mode === "respond"
	)
		return {
			...clarifyTopic("支出の再分析なら、確認したい月を教えてください。明細の再送は不要です。"),
			thread: input.pending.thread,
		};
	if (answers.relation?.choice === "spending_detail" && monthlyIntent(response)) {
		// A change of view does not invalidate a verified period. The planner
		// checks the actual delivered months, conflicts and explicit replacements.
		const match = matchThread(input, answers.thread);
		if (
			monthlyContext(input) &&
			deliveredPair(input) &&
			"thread" in match &&
			match.thread === input.previous &&
			!input.pending &&
			periodCompatible(input, answers, response.intent)
		)
			return { ...response, ...match, continued: true, approval: true, mode: "read" };
		// Uncertainty about the earlier topic does not erase an explicit period.
		// Do not inherit a target, approval or search permission from that topic.
		if (
			input.statedMonth &&
			!input.hasQuote &&
			!input.pending &&
			(answers.thread.choice === "new" ||
				(answers.thread.confidence < topicThreshold &&
					input.candidates.some((_, i) => answers.thread.choice === `t${i}`))) &&
			periodCompatible(input, answers, response.intent)
		)
			return { ...response, mode: "read", approval: true, start: true, tentative: true };
		return clarifyTopic("どの月の支出を確認しましょうか？");
	}
}
function periodCompatible(input: RoutingInput, a: Answers, intent: Route["intent"]) {
	if (!intent || (a.needs_history && certain(a.needs_history, 0.7, 0.7))) return false;
	const { evidence } = a;
	if (!evidence || evidence.confidence < 0.9) return true;
	// The household report has no standalone evidence choice. A change of
	// view only carries the period; never reuse the previous amount.
	if (evidence.choice === "none")
		return (
			input.statedMonth === true || intent === "household" || input.previousSource === "household"
		);
	return sameRead(input, evidence, intent);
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
function topicConflict(
	input: RoutingInput,
	{ thread }: Awaited<ReturnType<DecisionEngine["decide"]>>,
	response: Route,
): Route | undefined {
	if (thread.choice === "ambiguous" && !input.pending) return clarifyTopic();
	if (!input.pending && input.previous && thread.confidence >= 0.9) {
		const selected = matchThread(input, thread);
		if ("thread" in selected && selected.thread && selected.thread !== input.previous) {
			return { ...response, ...selected };
		}
	}
}
function compatibleAdvice(
	input: RoutingInput,
	intent: { choice: string; confidence: number } | undefined,
	response: Route,
) {
	if (response.intent === "spending") return monthlyContext(input);
	return response.mode === "respond" && intent?.choice === "other" && intent.confidence >= 0.9;
}
function canAdvise(input: RoutingInput, answers: Answers, response: Route) {
	if (!compatibleAdvice(input, answers.intent, response) || input.hasQuote || blocksReview(input))
		return false;
	if (answers.needs_history && certain(answers.needs_history, 0.7, 0.7)) return false;
	return precedingExchange(input.recent)?.reply.id.startsWith("answer:");
}
function relatedTopic(
	input: RoutingInput,
	answers: Awaited<ReturnType<DecisionEngine["decide"]>>,
	response: Route,
): Route | undefined {
	const { relation, thread } = answers;
	if (input.quotedThread && input.previous)
		return quotedNotice(response, input.quotedThread, relation);
	const conflict = topicConflict(input, answers, response);
	if (conflict) return conflict;
	const continuation =
		verifiedContinuation(input, answers, response) ?? resolveFollowup(input, answers, response);
	if (continuation) return continuation;
	const linked = relationRoute(input, relation, response);
	const asset = linkedAsset(input, linked, response);
	if (asset) return asset;
	if (linked?.continued && input.recent.at(-2)?.id.startsWith("push:")) {
		const match = matchThread(input, thread);
		const other = "thread" in match ? match.thread : undefined;
		if (other && other !== linked.thread)
			return {
				mode: "respond",
				approval: true,
				clarification: "直前の通知の件ですか？ それとも別の話題ですか？",
			};
	}
	return linked;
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
function monthlyIntent(response: Route) {
	return response.intent === "spending" || response.intent === "household";
}
