import { inventory } from "../agent/verified-reply";
import { clarification, precedingExchange } from "../conversation/continuation";
import type { ConversationMessage, ConversationMode } from "../conversation/conversation";
import type { DecisionEngine, DecisionRequest } from "../ports/decision-engine";
import {
	evidenceQuestion,
	intentCriteria,
	relationQuestion,
	replyQualityQuestion,
	replyRecipient,
	routingQuestions,
	suggestionRelation,
} from "../prompts/decisions";
import { type RoutingInput, routingContext } from "./routing-context";

export type { RoutingInput, ThreadCandidate } from "./routing-context";
export type Route = {
	mode: ConversationMode;
	sourceOnly?: string;
	replyOnly?: string;
	replyChain?: true;
	directed?: true;
	spendingDetail?: boolean;
	advice?: true;
	need?: Exclude<keyof typeof evidenceQuestion.criteria, "none">;
	replyGap?: "context" | "initiative" | "topic";
	answered?: boolean;
	continued?: boolean;
	collection?: boolean;
	clarification?: string | undefined;
	thread?: string;
	start?: boolean;
	proposeJob?: boolean;
	improvement?: "ask" | "consult" | "withdraw" | "investigate";
	intent?: Exclude<keyof typeof intentCriteria, "other" | "investigate">;
	lookup?: boolean;
	declineButton?: string;
	approval?: boolean;
	photo?: string;
	originals?: ConversationMessage[];
};

// A question can be part of an exchange without making the user's next
// message feedback, a confirmed answer or permission to read a new source.
function deliveredPair(input: RoutingInput) {
	const pair = precedingExchange(input.recent);
	if (
		pair?.reply.id.startsWith("answer:") &&
		!pair.latest.id.startsWith("postback:") &&
		!pair.user.id.startsWith("postback:")
	)
		return pair;
}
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
		criteria[`t${i}`] = `threadsのt${i}の続き`;
	});
	criteria.ambiguous = "複数の相談が同程度に当てはまり、対象を一つに絞れない";
	return {
		input: routingContext(input, monthlyContext(input)),
		questions: {
			evidence: evidenceQuestion,
			...(reviewable(input) ? { reply_quality: replyQualityQuestion } : {}),
			...(input.declinable
				? { relation: suggestionRelation }
				: pending || previous
					? { relation: relationQuestion }
					: {}),
			directed_to_bot:
				input.passive && addressedExchange(input)
					? replyRecipient
					: { type: "noul", instructions: routingQuestions.directed_to_bot },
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
		},
	};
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
	if (input.declinable && answers.relation?.choice === "dismiss_suggestion")
		return declineSuggestion(input, answers);
	return reviewedRoute(input, answers, !!request.questions.reply_quality);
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

// An explicit recipient decision always wins over a topic match, including a pending topic.
// Only the same speaker's single verified previous source can authorize a narrower read.
function recipient(input: RoutingInput, answers: Answers, response: Route) {
	if (!input.passive) return "direct";
	const direct = answers.directed_to_bot;
	if (direct.choice === "family" || direct.choice === "unclear") return "observe";
	if (certain(direct)) return "direct";
	if (certain(direct, 0.9) && input.previousSource) {
		const previous = verifiedContinuation(input, answers, response);
		if (previous) return { ...previous, sourceOnly: input.previousSource };
	}
	return certain(direct, 0.6, 0.6) ? "limited" : "passive";
}

function reviewedRoute(input: RoutingInput, answers: Answers, review: boolean): Route {
	const response = responseRoute(
		answers.schedule_read,
		answers.improvement_request,
		answers.intent,
	);
	const access = recipient(input, answers, response);
	if (typeof access === "object") return access;
	if (access === "observe") return { mode: "observe", ...observedTopic(input, answers.thread) };
	if (access === "limited" || access === "passive")
		return indirectRoute(input, answers, response, access);
	let route = resolveRequest(input, answers, response);
	if (input.passive && certain(answers.should_participate)) {
		const { improvement: _ignored, ...proposal } = route;
		route = { ...proposal, approval: true };
	}
	if (input.passive) route.directed = true;
	const need = evidenceChoice(answers.evidence);
	if (need) route.need = need;
	if (need === "consult" || need === "previous_result") route = consultation(route);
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
	return { ...route, mode: "read" };
}

function resolveRequest(input: RoutingInput, answers: Answers, response: Route): Route {
	if (input.investigation && !input.passive)
		return investigationRoute(input, response, answers.intent, answers.relation);
	const linked = relatedTopic(input, answers, response);
	if (linked && linked.mode !== "observe") return linked;
	if (input.quotedThread && !input.passive) return { ...response, thread: input.quotedThread };
	if (linked?.mode === "observe" && input.pending)
		return {
			mode: "respond",
			approval: true,
			clarification: "進めていた相談の続きですか？ 今回の用件だけ教えてください。",
		};
	return { ...response, ...matchThread(input, answers.thread, answers.needs_history) };
}

function observedTopic(input: RoutingInput, thread: Answers["thread"]) {
	const match = matchThread(input, thread);
	return "thread" in match ? { thread: match.thread } : {};
}
function indirectRoute(
	input: RoutingInput,
	answers: Answers,
	response: Route,
	access: "limited" | "passive",
): Route {
	const {
		thread,
		should_participate: suggest,
		should_propose_job: propose,
		schedule_read: read,
	} = answers;
	// Same-speaker replies below the read threshold can only use what the
	// assistant already said. No new source, search, command or approval.
	if (
		access === "limited" &&
		answers.directed_to_bot.choice === "assistant" &&
		input.previous &&
		thread.choice !== "new" &&
		replyMatches(input, answers)
	) {
		const pair = addressedExchange(input);
		if (pair)
			return {
				mode: "respond",
				approval: true,
				thread: input.previous,
				replyOnly: pair.reply.id,
				...(explainsChain(input, answers) ? { replyChain: true as const } : {}),
			};
	}
	if (input.pending) return { mode: "observe" };
	if (requiresRecipient(response) || answers.relation?.choice === "spending_detail")
		return verifyRecipient(input, answers.directed_to_bot);
	const match = matchThread(input, thread);
	if (access === "limited")
		return { ...ambiguousResponse(response), approval: true, ...observedTopic(input, thread) };
	if (worthwhile(propose, read)) return { mode: "suggest", proposeJob: true, ...match };
	if (certain(suggest)) return { mode: "suggest", ...match };
	if (thread.choice === "new" && thread.confidence >= 0.8) return { mode: "observe", start: true };
	return { mode: "observe", ...match };
}

function explainsChain(input: RoutingInput, answers: Answers) {
	return (
		!input.pending &&
		certain(answers.directed_to_bot, 0.9) &&
		answers.relation?.choice === "continuation" &&
		answers.relation.confidence >= 0.9 &&
		observedTopic(input, answers.thread).thread === input.previous
	);
}
function replyMatches(input: RoutingInput, answers: Answers) {
	// An independent question in the very same exchange can still refer to
	// a plain explanation. Never widen that exception to an earlier data read.
	if (!conflictingTopic(input, answers)) return true;
	return (
		!input.previousSource &&
		!input.priorMonthly &&
		!certain(answers.schedule_read) &&
		observedTopic(input, answers.thread).thread === input.previous
	);
}
function ambiguousResponse(response: Route): Route {
	return response.mode === "read" || response.intent === "once" ? response : { mode: "respond" };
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
	if (thread.confidence < 0.8) return lookup;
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
function verifyRecipient(input: RoutingInput, direct: Answers["directed_to_bot"]): Route {
	if (
		(monthlyContext(input) ||
			(direct.choice === "assistant" && input.previous && reviewable(input))) &&
		certain(direct, 0.6, 0.6)
	)
		return {
			mode: "respond",
			approval: true,
			clarification: "私への依頼なら、メンションしてもう一度送ってください。",
		};
	return { mode: "observe" };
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
		spendingDetail: true,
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
				return {
					mode: "respond",
					approval: true,
					clarification: "どの月の家計やカード利用を確認しましょうか？",
				};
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
function canReadPrevious(
	input: RoutingInput,
	direct: { noul: number; confidence: number },
	need: string,
) {
	if (!input.passive || certain(direct)) return true;
	// The categorical recipient question is only used on verified same-speaker replies.
	// A second high-confidence decision must match the single source we actually delivered.
	if (!input.previousSource || !certain(direct, 0.9)) return false;
	return (
		input.previousSource === "spending" ||
		(need === "previous_result" && !!inventory(input.previousSource))
	);
}
function conflictingTopic(
	input: RoutingInput,
	answers: Awaited<ReturnType<DecisionEngine["decide"]>>,
) {
	const { thread, relation } = answers;
	if (relation?.choice === "independent" && relation.confidence >= 0.9) return true;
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
	const need = previousNeed(input, answers.evidence) ?? repeatedRead(input, answers);
	if (!need || conflictingTopic(input, answers)) return;
	if (!canReadPrevious(input, answers.directed_to_bot, need)) return;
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
			mode: "respond",
			approval: true,
			thread: input.pending.thread,
			clarification: "支出の再分析なら、確認したい月を教えてください。明細の再送は不要です。",
		};
	if (answers.relation?.choice === "spending_detail" && monthlyIntent(response))
		return { mode: "respond", approval: true, clarification: "どの月の支出を確認しましょうか？" };
}
function clarifyTopic(): Route {
	return {
		mode: "respond",
		approval: true,
		clarification: "どの相談の続きでしょうか？ 話題か対象の月だけ教えてください。",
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
function requiresRecipient(response: Route) {
	return (
		["preferences", "leave_home", "read_link"].includes(response.intent ?? "") ||
		monthlyIntent(response)
	);
}
function monthlyIntent(response: Route) {
	return response.intent === "spending" || response.intent === "household";
}
