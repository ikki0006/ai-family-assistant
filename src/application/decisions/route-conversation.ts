import { period } from "../../domain/threads/period";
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
import { type RoutingInput, deliveredPair, routingContext, sharedAnswer } from "./routing-context";

export type { RoutingInput, ThreadCandidate } from "./routing-context";
const topicThreshold = 0.8;
export type TurnDecision = {
	period?: string | null;
	mode: ConversationMode;
	separate?: true;
	settingsSource?: true;
	tentative?: true;
	correction?: true;
	external?: keyof typeof externalQuestion.criteria | "unknown" | "review" | "reuse_only";
	directed?: true;
	detailRequested?: boolean;
	advice?: true;
	need?: Exclude<keyof typeof evidenceQuestion.criteria, "none"> | "schedule";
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
			: pending || previous || candidates.length || input.quotedThread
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
	engine: DecisionEngine,
): Promise<TurnDecision> {
	const latest = input.recent.at(-1);
	const selected = latest && period(latest.text, latest.occurredAt);
	if (input.quotedThread && !input.passive && latest?.id.startsWith("postback:"))
		return {
			mode: "respond",
			thread: input.quotedThread,
			...(selected !== undefined ? { period: selected } : {}),
		};
	const request = decisionRequest(input);
	const answers = await engine.decide(request);
	const result = finishDecision({ ...input, period: selected }, request, answers);
	if (selected !== undefined && result.mode !== "observe") result.period = selected;
	return result;
}
function finishDecision(
	input: RoutingInput,
	request: DecisionRequest,
	answers: Answers,
): TurnDecision {
	if (JSON.parse(request.input).truncated)
		return {
			mode: input.passive && !certain(answers.directed_to_bot) ? "observe" : "read",
			approval: true,
			external: "unknown",
		};
	if (input.declinable && answers.relation?.choice === "dismiss_suggestion")
		return declineSuggestion(input, answers);
	const result = constrain(
		reviewedRoute(input, answers, !!request.questions.reply_quality),
		answers,
	);
	if (answers.intent && ["remember", "forget", "preferences"].includes(answers.intent.choice))
		result.settingsSource = true;
	if (
		answers.relation?.choice === "correction" &&
		answers.relation.confidence >= 0.9 &&
		result.thread &&
		result.mode === "read" &&
		(!input.hasQuote || input.quotedThread === result.thread)
	)
		result.correction = true;
	return result;
}
function constrain(route: TurnDecision, answers: Answers) {
	// A history hint can prompt a local check. It cannot choose the topic or authorise a search.
	if (answers.thread.choice === "search") route.refersBack = true;
	const policy = answers.external;
	if (route.mode !== "observe" && (policy || route.need === "local"))
		route.external =
			route.need === "local" || policy?.choice === "local" ? "local" : externalPolicy(policy);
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
): TurnDecision {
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

function validGap(
	input: RoutingInput,
	choice: string,
): choice is NonNullable<TurnDecision["replyGap"]> {
	if (input.quotedThread) return choice === "topic";
	return choice === "context" || choice === "initiative";
}
type Answers = Awaited<ReturnType<DecisionEngine["decide"]>>;

function evidenceChoice(evidence: Answers["evidence"]) {
	if (!evidence || !(evidence.confidence >= 0.9)) return;
	return Object.keys(evidenceQuestion.criteria).find(
		(k): k is NonNullable<TurnDecision["need"]> => k !== "none" && k === evidence.choice,
	);
}

// Recipient decides whether to answer. Once accepted, evidence and topic resolution
// are shared. A conversational reply alone never grants authority to make changes.
function reviewedRoute(input: RoutingInput, answers: Answers, review: boolean): TurnDecision {
	const direct = answers.directed_to_bot;
	if (input.passive && (direct.choice === "family" || direct.choice === "unclear"))
		return { mode: "observe", ...observedTopic(input, answers.thread) };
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

function acceptedRoute(input: RoutingInput, a: Answers, readOnly: boolean): TurnDecision {
	const request = responseRoute(a.schedule_read, a.improvement_request, a.intent);
	const response = readOnly ? { ...readRequest(request), mode: "read" as const } : request;
	const { pending: _pending, ...withoutQuestion } = input;
	let route = bindRequest(readOnly ? withoutQuestion : input, a, response);
	if (input.passive && certain(a.should_participate)) {
		const { improvement: _unused, ...other } = route;
		route = { ...other, approval: true };
	}
	const need = evidenceChoice(a.evidence);
	if (need) route.need = need;
	if (need === "consult" || need === "previous_result") route = consultation(route);
	if (readOnly) return { ...route, mode: "read", approval: true, directed: true };
	return input.passive ? { ...route, directed: true } : route;
}

// The selected storage thread alone does not import a subject. An independent
// request may share its transcript but starts with no answer or prior parameters.
function bindRequest(input: RoutingInput, a: Answers, response: TurnDecision): TurnDecision {
	const selected = matchThread(input, a.thread, a.needs_history);
	const chosen = "thread" in selected ? selected.thread : undefined;
	const relation = a.relation && a.relation.confidence >= 0.9 ? a.relation.choice : undefined;
	if (relation === "independent") {
		// The archive can group separate requests. It cannot supply arguments.
		return {
			...response,
			...("photo" in selected ? { photo: selected.photo } : {}),
			...(chosen ? { thread: chosen } : {}),
			separate: true,
		};
	}
	if (input.investigation && !input.passive)
		return investigationRoute(input, response, a.intent, a.relation);
	if (input.quotedThread && input.previous)
		return quotedNotice(response, input.quotedThread, a.relation);
	if (input.quotedThread && !input.passive && !input.pending)
		return { ...response, thread: input.quotedThread };
	return bindReference(input, a, response, selected, chosen, relation);
}
function bindReference(
	input: RoutingInput,
	a: Answers,
	response: TurnDecision,
	selected: ReturnType<typeof matchThread>,
	chosen?: string,
	relation?: string,
): TurnDecision {
	if (
		"lookup" in selected &&
		selected.lookup &&
		!["answer", "withdraw", "history"].includes(relation ?? "")
	)
		return { ...response, ...selected };
	if (a.thread.choice === "ambiguous" && !input.pending) return clarifyTopic();
	const context = activeExchange(input, a);
	if (context.previous && (relation === "relative" || relation === "departure"))
		return continuedRoute(context.recent, context.previous, relation, response) ?? response;
	const pending = pendingReply(context, a, response);
	if (pending) return pending;
	const anchor = chosen ?? context.previous;
	const point = checkedReference(
		context.candidates.find((c) => c.id === anchor),
		context.period,
	);
	const continuation = linkEvidence(context, a, response, point);
	if (continuation)
		return context.pending && !continuation.tentative
			? { ...continuation, answered: true }
			: continuation;
	return unlinkedRequest(context, a, response, selected, chosen, relation);
}
function unlinkedRequest(
	context: RoutingInput,
	a: Answers,
	response: TurnDecision,
	selected: ReturnType<typeof matchThread>,
	chosen?: string,
	relation?: string,
): TurnDecision {
	if (
		chosen &&
		chosen !== context.previous &&
		context.recent.at(-2)?.id.startsWith("push:") &&
		relation === "continuation"
	)
		return {
			mode: "respond",
			approval: true,
			clarification: "直前の通知の件ですか？ それとも別の話題ですか？",
		};
	if (a.relation?.choice === "detail" && response.intent === "spending")
		return { ...response, tentative: true, approval: true, detailRequested: true };
	if (context.pending)
		return {
			...clarifyTopic("どの相談への返事か、一つだけ教えてください。明細の再送は不要です。"),
			thread: context.pending.thread,
		};

	if (
		context.previous &&
		(!chosen || chosen === context.previous) &&
		relation &&
		["continuation", "relative", "departure", "collection", "correction"].includes(relation)
	)
		return continuedRoute(context.recent, context.previous, relation, response) ?? response;
	return {
		...response,
		...selected,
		...(relation === "unclear" ? { separate: true as const } : {}),
	};
}

function pendingReply(input: RoutingInput, a: Answers, r: TurnDecision): TurnDecision | undefined {
	const pending = input.pending;
	if (!pending) return;
	const choice = a.relation && a.relation.confidence >= 0.9 ? a.relation.choice : undefined;
	if (pending.improvement && choice === "withdraw")
		return { mode: "respond", thread: pending.thread, answered: true, improvement: "withdraw" };
	if (pending.target) return targetReply(input, r);
	if (
		choice !== "history" &&
		choice !== "answer" &&
		!(choice === "continuation" && pending.latest && !pending.improvement)
	)
		return;
	const detail = monthlyContext(input);
	const request =
		!pending.improvement && r.mode === "read" ? r : answerHint(pending.improvement, choice, r);
	return {
		mode: choice === "history" ? "read" : "respond",
		...request,
		thread: pending.thread,
		answered: true,
		...(detail ? { detailRequested: true } : {}),
	};
}

type Point = RoutingInput["candidates"][number];
function checkedReference(point: Point | undefined, value?: string | null) {
	if (!point?.resume?.month) return point;
	return value ? { ...point, matchesTarget: point.resume.month === value } : point;
}
function referenceOnly(input: RoutingInput, a: Answers, r: TurnDecision) {
	if (input.hasQuote || input.investigation || r.improvement || certain(a.schedule_read))
		return false;
	if (r.intent && r.mode !== "read") return false;
	if (a.needs_history && certain(a.needs_history, 0.7, 0.7)) return false;
	return (
		!input.pending ||
		(!input.pending.improvement &&
			(!!input.pending.latest || !!input.pending.explained) &&
			input.pending.thread === input.previous)
	);
}
function ownerOf(input: RoutingInput, point?: Point) {
	const speaker = input.recent.at(-1)?.speaker;
	return !!speaker && speaker !== "unknown" && point?.resume?.goal.speaker === speaker;
}
function linkEvidence(
	input: RoutingInput,
	a: Answers,
	r: TurnDecision,
	point?: Point,
): TurnDecision | undefined {
	if (!referenceOnly(input, a, r)) return;
	const thread = point?.id ?? input.previous;
	if (!thread) return;
	const prior = thread === input.previous && !!precedingExchange(input.recent);
	const matched = !!point && point.id === observedTopic(input, a.thread).thread;
	if (!prior && !matched) return;
	const need = evidenceChoice(a.evidence);
	const link = { thread, continued: true, approval: true };
	if (
		prior &&
		deliveredPair(input) &&
		need &&
		["previous_result", "resume_card", "resume_analysis"].includes(need)
	)
		return { ...r, mode: "read", ...link, need };
	if (!a.relation || !references.has(a.relation.choice)) return;
	if (a.relation.confidence < 0.9 || (!matched && a.thread.confidence < topicThreshold))
		return uncertainReference(input, a, r, point, a.relation);
	if (!prior) return;
	return currentRead(input, a, r, point, matched, link);
}
const references = new Set(["continuation", "correction", "advice", "detail", "history", "answer"]);
type Link = { thread: string; continued: boolean; approval: boolean };
function currentRead(
	input: RoutingInput,
	a: Answers,
	r: TurnDecision,
	point: Point | undefined,
	matched: boolean,
	link: Link,
): TurnDecision | undefined {
	const kind = point?.resume?.kind ?? input.previousSource;
	if (r.intent && r.intent !== kind) return;
	const need = evidenceChoice(a.evidence);
	const choice = a.relation?.choice;
	const answer = { ...r, ...link, mode: "read" as const };
	if (choice === "advice" && deliveredPair(input)) {
		const reuse =
			kind &&
			matched &&
			a.evidence &&
			Object.hasOwn(evidenceQuestion.criteria, a.evidence.choice) &&
			!need;
		return { ...answer, advice: true, ...(reuse ? { need: "previous_result" as const } : {}) };
	}
	const supplement =
		!r.intent &&
		a.evidence &&
		!need &&
		point?.resume &&
		!point.resume.gap &&
		proposalPurpose(point.resume.purpose);
	if (
		kind &&
		matched &&
		(need === kind || supplement || (choice === "detail" && inventory(kind) && !need))
	)
		return { ...answer, need: "previous_result" };
	return detailRead(a, link, input, matched && !need);
}
function detailRead(
	a: Answers,
	link: Link,
	input: RoutingInput,
	matched: boolean,
): TurnDecision | undefined {
	const choice = a.relation?.choice;
	if (!choice || !a.intent || a.intent.confidence < 0.9 || !monthlyContext(input)) return;
	const intent = a.intent.choice;
	const source = input.previousSource;
	if (source !== "spending" && source !== "household") return;
	if (intent !== "other" && intent !== source) return;
	const detail = choice === "detail";
	const read = detail || intent === source;
	return {
		...link,
		mode: read || choice === "history" ? "read" : "respond",
		...(read ? { intent: source } : {}),
		detailRequested: detail || !read,
		...(detail && matched && intent === "spending" ? { need: "resume_card" as const } : {}),
	};
}

// Uncertain links supply at most a local reference. They never answer a pending
// question, authorize sending a query, or select a different speaker's action.
function uncertainReference(
	input: RoutingInput,
	a: Answers,
	r: TurnDecision,
	point: Point | undefined,
	relation: NonNullable<Answers["relation"]>,
): TurnDecision | undefined {
	if (!point || !ownerOf(input, point)) return;
	const source = point.resume;
	if (!source || point.matchesTarget === false) return;
	if (!candidateAgrees(input, a, point, source)) return;
	const same = point.id === input.previous && !!deliveredPair(input);
	const link = {
		thread: point.id,
		mode: "read" as const,
		continued: true,
		approval: true,
		tentative: true as const,
	};
	const need = evidenceChoice(a.evidence);
	if (source.kind && r.intent === source.kind && a.thread.confidence >= 0.9) {
		const result = explicitReference(a, point, same, source.kind);
		if (result) return { ...r, ...link, ...result };
		return;
	}
	if (!same || r.intent || need || a.thread.confidence < 0.6) return;
	if (
		a.external?.choice === "named" &&
		a.external.confidence >= 0.9 &&
		a.thread.confidence >= 0.9 &&
		source.kind === input.previousSource
	)
		return;
	return corroboratedRead(point, source, a, relation, link);
}
function corroboratedRead(
	point: Point,
	source: NonNullable<Point["resume"]>,
	a: Answers,
	relation: NonNullable<Answers["relation"]>,
	link: Link & { mode: "read"; tentative: true },
) {
	const agrees = !!source.kind && a.evidence?.choice === resumeNeed(source.kind);
	if (relation.confidence < 0.6 && !(a.thread.confidence >= 0.9 && (point.matchesTarget || agrees)))
		return;
	const retry = point.matchesTarget && source.gap === "read";
	const advice =
		["advice", "detail"].includes(relation.choice) && a.thread.confidence >= topicThreshold;
	const target = source.kind && (retry || advice) ? resumeNeed(source.kind) : undefined;
	return { ...link, ...(target ? { need: target, advice: true as const } : {}) };
}
function candidateAgrees(
	input: RoutingInput,
	a: Answers,
	point: Point,
	source: NonNullable<Point["resume"]>,
) {
	const selected = input.candidates.find((_, i) => a.thread.choice === `t${i}`);
	const only =
		input.candidates.length === 1 &&
		!input.moreCandidates &&
		!!source.kind &&
		a.evidence?.choice === resumeNeed(source.kind);
	return selected?.id === point.id || (only && a.thread.confidence < topicThreshold);
}
function explicitReference(a: Answers, point: Point, same: boolean, kind: string) {
	const need = evidenceChoice(a.evidence);
	if (a.evidence && a.evidence.confidence >= 0.9 && !need) return;
	if (
		!same &&
		point.matchesTarget === undefined &&
		point.resume &&
		proposalPurpose(point.resume.purpose) &&
		a.evidence?.choice === "previous_result"
	)
		return { need: "previous_result" as const };
	if (need && !compatibleRead(kind, need)) return;
	return { detailRequested: true };
}
function compatibleRead(source: string, need: string) {
	return (
		source === need ||
		(source === "spending" && ["card", "analysis", "resume_card", "resume_analysis"].includes(need))
	);
}
function activeExchange(input: RoutingInput, answers: Answers): RoutingInput {
	if (!input.pending || !differentTopic(input, answers)) return input;
	const {
		pending: _pending,
		previous: _previous,

		previousSource: _source,
		...rest
	} = input;
	return rest;
}
function differentTopic(input: RoutingInput, answers: Answers) {
	if (independent(answers.relation)) return true;
	if (answers.relation?.choice === "unclear" && !input.pending?.target) return false;
	if (
		!input.pending?.target &&
		(answers.relation?.choice === "answer" ||
			answers.relation?.choice === "history" ||
			answers.thread.choice === "new")
	)
		return false;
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
function targetReply(input: RoutingInput, response: TurnDecision): TurnDecision | undefined {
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
function consultation(route: TurnDecision): TurnDecision {
	// Intent and evidence are independent. Do not offer a mutation or accept
	// pending approval when the same decision described a hypothetical question.
	if (route.improvement || (route.intent && route.mode === "respond") || route.intent === "finish")
		return {
			mode: "respond",
			approval: true,
			clarification:
				"今は試算や説明だけでよいですか？ 実際に変更する場合は、対象と変更内容を確認します。",
		};
	return { ...route, mode: "read" };
}

function resumeNeed(kind: string) {
	return inventory(kind) ?? (kind === "spending" ? ("resume_analysis" as const) : undefined);
}
function proposalPurpose(purpose: string) {
	return ["analysis", "resume_analysis", "local", "advice"].includes(purpose);
}
// Decisions identified both the same task and its source, but the exact
// form of the request is uncertain. Refresh just that source before answering.
function independent(relation: Answers["relation"]) {
	return relation?.choice === "independent" && relation.confidence >= 0.9;
}
function observedTopic(input: RoutingInput, thread: Answers["thread"]) {
	const match = matchThread(input, thread);
	return "thread" in match ? { thread: match.thread } : {};
}
// Keep only non-mutating shortcuts. A one-off reminder hint is also used to
// correct false success claims, but cannot issue a command in read mode.
function readRequest(response: TurnDecision): TurnDecision {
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
			return { mode: response.mode, ...(response.need ? { need: response.need } : {}) };
	}
}
function passiveRoute(input: RoutingInput, answers: Answers): TurnDecision {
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
	response: TurnDecision,
	intent?: { choice: string; confidence: number },
	relation?: { choice: string; confidence: number },
): TurnDecision {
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
): TurnDecision {
	if (certain(read)) return { mode: "read", need: "schedule" };
	if (improvement && certain(improvement, 0.6, 0.6))
		return { mode: "respond", improvement: certain(improvement) ? "consult" : "ask" };
	if (intent && intent.confidence >= 0.9) {
		const choice = Object.keys(intentCriteria).find(
			(key): key is NonNullable<TurnDecision["intent"]> =>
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
function answerHint(improvement: boolean, choice: string, response: TurnDecision) {
	if (!improvement && choice === "answer" && response.intent === "preferences")
		return { intent: "preferences" as const };
	return !improvement && choice === "answer" && response.intent === "once"
		? { intent: "once" as const }
		: {};
}
function continuedRoute(
	recent: ConversationMessage[],
	thread: string,
	choice: string,
	response: TurnDecision,
): TurnDecision | undefined {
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
	return (
		!!exchange && (input.previousSource === "spending" || input.previousSource === "household")
	);
}
function clarifyTopic(
	clarification = "どの相談の続きでしょうか？ 話題か対象の月だけ教えてください。",
): TurnDecision {
	return {
		mode: "respond",
		approval: true,
		asksTarget: true,
		clarification,
	};
}
function quotedNotice(
	response: TurnDecision,
	thread: string,
	relation?: { choice: string; confidence: number },
): TurnDecision {
	if (relation && relation.confidence >= 0.9) {
		if (relation.choice === "independent") return { ...response, separate: true, approval: true };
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

// Collapse the classifier's purpose and its evidence hint at the acceptance boundary.
// Explicit actions and a read-only request never increase each other's authority.
export function acceptedRequest(
	route: TurnDecision,
	sources: string[],
	hasPriorPeriod: boolean,
	gap?: string,
) {
	if (route.mode === "suggest" || route.improvement || route.collection) return {};
	const action = route.intent;
	if (action && action !== "spending") return { purpose: action };
	const requested = route.need;
	const source = sources.length === 1 ? sources[0] : undefined;
	const previous = priorEvidence(route, gap);
	const replaces = hasPriorPeriod && route.period !== undefined && !route.correction;
	const inferred = previous && source && !replaces ? resumeNeed(source) : undefined;
	const purpose = inferred ?? requested ?? action;
	const required = inventory(purpose ?? "");
	const combined =
		previous && sources.length > 1 && sources.every((k) => inventory(k)) ? sources : undefined;
	return { purpose, required: required ?? combined };
}

function priorEvidence({ intent, need, advice, external, correction }: TurnDecision, gap?: string) {
	if (need) return need === "previous_result";
	return advice || external === "named" || (gap === "read" && (!intent || correction));
}
