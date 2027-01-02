import { calendarAccessTool, calendarTool } from "../application/agent/calendar";
import { conversationTools } from "../application/agent/conversation-tools";
import type { TurnPlan } from "../application/agent/run-agent";
import { savedDocumentTool } from "../application/agent/saved-document";
import { inventory } from "../application/agent/verified-reply";
import { answerWithSearch } from "../application/conversation/answer-with-search";
import {
	MessageTooLongError,
	buildContext,
	contextSize,
	recentContext,
} from "../application/conversation/build-context";

import { precedingExchange } from "../application/conversation/continuation";
import type { GenerationInput } from "../application/conversation/conversation";
import type { ConversationSnapshot } from "../application/conversation/conversation";
import { readLink } from "../application/conversation/read-link";
import { parseReplyChoices } from "../application/conversation/reply-choices";
import { consultSource } from "../application/improvements/consult-source";
import { improvementSpecification } from "../application/improvements/handle-improvement";
import {
	improvementSummary,
	investigationRequest,
} from "../application/improvements/investigation";
import {
	adjacentMonths,
	assetPanel,
	familyAssetQuery,
	reviewMonth,
	spendingAdvice,
	targetMonth,
	verifiedMonth,
} from "./assets";
import { calendarChanges } from "./calendar-changes";
import { documentAddress, documentLink, privateLinks } from "./document-link";
import { sharedCalendar } from "./shared-calendar";

import { directInquiry, proposeRemoval } from "../application/agent/direct-inquiry";
import {
	memoryInventory,
	relevantMemories,
	scopedFacts,
} from "../application/memory/memory-commands";
import { rememberText } from "../application/memory/remember-text";
import { providers } from "../infrastructure/google-calendar/oauth";
type BuildInput = (instructions: string[], spaces?: string[]) => GenerationInput;
import type { GenerationJob } from "../application/ports/generation-queue";
import type { ReadTool } from "../application/ports/read-tools";
import { AiUsageLimitError } from "../application/ports/text-generator";
import { assistantNames } from "../application/prompts/identity";
import { monthlyReadPrompt, readToolsPrompt } from "../application/prompts/read-tools";
import { combinedPrompt, planningPrompts } from "../application/prompts/tool-agent";
import type { FailureCode } from "../core/diagnostics";
import { progress } from "../domain/jobs/workflow";
import { departure } from "../domain/proactive/home";
import { weatherScope, zones } from "../domain/proactive/weather";
import { correctReminderClaim } from "../domain/reminders/review";
import { type Candidate, type PriorItem, displayedOrder } from "../domain/threads/delivered-order";
import { createSourceRepository } from "../infrastructure/github/source-repository";
import type { PendingQuestions } from "../infrastructure/memory/pending-questions";
import type { SessionConversationStore } from "../infrastructure/memory/session-conversation-store";
import type { ConversationLog } from "../infrastructure/observability/diagnostics";
import { briefingSettings } from "../infrastructure/persistence/d1/briefings";
import { createFamilyProfiles } from "../infrastructure/persistence/d1/family-profiles";
import { automaticRequests } from "../infrastructure/persistence/d1/improvement-repository";
import { createLongTermMemory } from "../infrastructure/persistence/d1/long-term-memory";
import { createReminderRepository } from "../infrastructure/persistence/d1/reminders";
import { createTavilyPageReader } from "../infrastructure/search/tavily-page-reader";
import { createTavilyWebSearch } from "../infrastructure/search/tavily-web-search";
import { currentCollectionReply, holidayReference } from "./collection-check";
import type { Bindings } from "./create-app";
import { planToolTurn } from "./plan-tool-turn";
import type { Routed } from "./route-thread";
import { forecastSource } from "./weather";

import { proposeRule } from "./memory-rules";
import { suggestJob } from "./suggest-job";
export class ConversationPlanner {
	constructor(
		private readonly env: Bindings,
		private readonly log: ConversationLog,
		private readonly store: SessionConversationStore,
		private readonly questions: PendingQuestions,
		private readonly generator: (
			timeoutMs: number,
			tools?: ReadTool[],
		) => import("../application/ports/text-generator").TextGenerator,
		private readonly reserve: () => Promise<boolean>,
	) {}
	private readonly reads = new Set<string>();
	private inheritedReads?: string[];
	private candidates: Candidate[] = [];
	private searchBody: string | undefined;
	private priorItems: PriorItem[] = [];
	rememberTargets(
		reply: string,
		source: string,
		operation: TurnPlan["operation"],
		text: string,
		route?: Routed,
	) {
		// Only the delivered body supplies ordinals, never citations or confirmation text.
		if (operation && (!route || !("withLookup" in operation) || text !== operation.question))
			return;
		const body = this.searchBody;
		const displayed = body && text.includes(body) ? body : operation ? "" : text;
		if (this.directed && !this.rateLimited)
			this.store.reviews.rememberTargets(
				reply,
				source,
				this.reads,
				this.localOnly,
				displayedOrder(displayed, this.candidates),
			);
		if (!operation && !this.rateLimited && route && route.mode !== "suggest")
			this.store.reviews.rememberPoint(reply, source, this.log.trace, route.resume);
	}
	private localOnly = false;
	private canSearch: () => boolean = () => false;
	private namedOnly = false;
	private checkedIds?: string[];
	private review?: { ids: string[]; texts: string[] };
	private permitWeb(route: Routed, source: string, stage?: "plan" | "selected") {
		const scope = this.store.reviews.externalScope(route.thread, source);
		if (route.tentative || !scope || scope.policy !== route.external || scope.missing.length)
			return false;
		if (stage === "plan") this.checkedIds = scope.searched;
		if (stage === "selected" && scope.searched.some((id) => !this.checkedIds?.includes(id)))
			return false;
		if (scope.policy === "named")
			return (
				this.permitNamed(route, [...scope.limits, ...scope.review]) &&
				(!scope.review.length || (!!stage && this.sameReview(scope.review, route, stage)))
			);
		if (scope.policy === "reuse_only" || this.localOnly || scope.limits.length) return false;
		if (!stage && scope.policy === "reuse" && scope.searched.length) return false;
		if (scope.review.length) return !!stage && this.sameReview(scope.review, route, stage);
		return ["normal", "reuse"].includes(scope.policy);
	}
	private sameReview(ids: string[], route: Routed, stage: "plan" | "selected") {
		if (this.review)
			return (
				ids.length === this.review.ids.length && ids.every((id) => this.review?.ids.includes(id))
			);
		if (stage !== "plan") return false;
		const messages = route.snapshot.messages.filter((m) => m.role === "user" && ids.includes(m.id));
		if (messages.length !== ids.length || route.snapshot.revision !== this.store.meta().revision)
			return false;
		const texts = messages.map((m) => m.text);
		if (contextSize(JSON.stringify(texts)) > 5000) return false;
		this.review = { ids, texts };
		return true;
	}
	private permitNamed(route: Routed, limits: string[]) {
		const { messages } = route.snapshot;
		const owner = messages.at(-1)?.speaker;
		const origin = this.monthly?.origin;
		if (
			!owner ||
			owner === "unknown" ||
			!origin ||
			this.analysis?.merchants.length !== 1 ||
			route.job.quotedMessageId
		)
			return false;
		const name = this.analysis.merchants[0];
		const request = messages.find((m) => m.id === origin);
		if (!name || !request?.text.normalize("NFKC").includes(name.normalize("NFKC"))) return false;
		return [origin, ...limits].every((id) =>
			messages.some((m) => m.id === id && m.speaker === owner),
		);
	}
	private blockExternalTools() {
		return this.localOnly && !this.namedOnly;
	}
	private webEnabled(route: Routed) {
		const latest = route.snapshot.messages.at(-1);
		return (
			!!latest && !!this.env.TAVILY_API_KEY?.trim() && this.permitWeb(route, latest.id, "plan")
		);
	}
	private usedHistory = false;
	private searched = false;
	private notice: string | undefined;
	correctedSearch = false;
	rateLimited = false;
	isPlainAnswer(generated: boolean, plan: ReturnType<typeof preparedTurn>) {
		return generated && !plan.operation && !plan.commit && !plan.read && !this.referenceOnly();
	}
	private referenceOnly() {
		return (
			this.memoryRead ||
			this.usedHistory ||
			this.usedCalendar ||
			this.calendarProposal ||
			this.documentStamp !== undefined ||
			this.preview ||
			!!this.assetRead
		);
	}
	private searchFacts(route: Routed, job: GenerationJob) {
		return !route.refersBack ||
			this.analysis ||
			this.notice ||
			this.hasReports ||
			route.resume ||
			job.quotedMessageId
			? []
			: this.relatedFacts;
	}
	private memoryRead = false;
	private relatedFacts: string[] = [];
	private preview = false;
	private hasReports = false;
	private monthly: { month: string; origin: string } | null | undefined;
	private analysis?: Awaited<ReturnType<typeof spendingAdvice>>;
	private spendingDetail = false;
	private directed = false;
	private deadline?: number;
	private requestedAnalysis = false;
	private analysisSelection(route: Routed) {
		if (!recoverable(route) || route.need || this.inheritedReads?.length || this.analysis) return;
		return () => {
			this.requestedAnalysis = true;
		};
	}
	private assetRead?: () => Promise<string>;
	private usedCalendar = false;
	private calendarProposal = false;
	private calendarCurrent?: () => Promise<boolean>;
	async sourcesCurrent() {
		return (!this.calendarCurrent || (await this.calendarCurrent())) && this.documentIsCurrent();
	}
	private topic: string | undefined;
	private documentStamp?: number;
	private documentQuestion: string | undefined;
	documentIsCurrent() {
		return (
			this.documentStamp === undefined ||
			this.store.threads.jobs.spaces.stamp() === this.documentStamp
		);
	}
	private async suggest(snapshot: ConversationSnapshot) {
		const latest = snapshot.messages.at(-1);
		if (!latest || latest.speaker === "unknown") return;
		const plan = await suggestJob(this.env, this.log, snapshot.messages);
		if (plan)
			return preparedTurn(
				{
					operation: { action: "research", request: { plan, source: latest.id, proactive: true } },
				},
				latest.speaker,
			);
	}
	private canReadFamilyData(job: GenerationJob, speaker: string) {
		return (
			!!this.env.DB &&
			speaker !== "unknown" &&
			job.groupId === this.env.LINE_ALLOWED_GROUP_ID?.trim()
		);
	}
	private referenceTarget(route: Routed, job: GenerationJob) {
		const active =
			route.resume?.basis ??
			job.quotedMessageId ??
			precedingExchange(route.snapshot.messages)?.reply.id;
		if (active) {
			const targets = this.store.reviews.targets(route.thread, active);
			// A search restriction belongs to the whole reply, including mixed sources.
			this.localOnly ||= targets.some((item) => item.local_only === 1);
			if (!canResume(route)) return;
			this.priorItems = this.store.reviews.order(route.thread, job.quotedMessageId);
			if (
				targets.length > 1 &&
				usesPreviousResult(route) &&
				targets.every((t) => inventory(t.kind))
			)
				this.inheritedReads = targets.map((t) => t.kind);
			if (targets.length) return targets.length === 1 ? targets[0] : undefined;
		}
		return this.noticeTarget(route);
	}
	private noticeTarget(route: Routed) {
		if (!route.priorNotice || !route.continues) return;
		const sources = this.store.threads.noticeTargets(route.thread, route.priorNotice, Date.now());
		const kinds = [...new Set(sources.map((s) => s.kind))];
		if (kinds.length === 1 && kinds[0]) return { kind: kinds[0] };
	}
	private resolveGoal(route: Routed, job: GenerationJob): Routed {
		if (!route.resuming || route.mode === "suggest") return route;
		const target = this.referenceTarget(route, job);
		if (!target || !canResume(route) || (route.intent && route.intent !== target.kind))
			return route;
		const retry = retryRead(route, target.kind);
		if (!retry && !usesPreviousResult(route)) return route;
		const need = inventory(target.kind);
		if (need) return { ...route, need, mode: "read", advice: true };
		const latest = route.snapshot.messages.at(-1);
		if (target.kind === "spending" && (retry || implicitPeriod(latest)))
			return {
				...route,
				need: "resume_analysis",
				mode: "read",
				advice: true,
			};
		return route;
	}
	private resolveMonthly(route: Routed, job: GenerationJob) {
		const latest = route.snapshot.messages.at(-1);
		if (!latest || !route.resuming || route.mode === "suggest") return;
		const rows = this.store.reviews.monthly(route.thread, latest.occurredAt, job.quotedMessageId);
		if (!rows.length) return null;
		this.hasReports = true;
		// An explicit replacement retires only earlier conditions. Additional targets still compete.
		const lastCorrection = rows.findIndex((r) => r.corrected === 1);
		const selected = lastCorrection < 0 ? rows : rows.slice(0, lastCorrection + 1);
		const verified = verifiedMonth(selected, route.snapshot);
		if (
			verified &&
			!job.quotedMessageId &&
			implicitPeriod(latest) &&
			this.store.reviews.interrupted(route.thread, latest.id, rows[0]?.source)
		)
			return null;
		if (
			verified &&
			route.resume?.gap === "read" &&
			route.resume.month &&
			verified.month !== route.resume.month
		)
			return null;
		if (
			verified &&
			this.canReadFamilyData(job, latest.speaker) &&
			reviewMonth(latest.text, { at: latest.occurredAt }) === undefined
		) {
			this.store.reviews.resuming(latest.id, verified.origin);
		}
		return verified;
	}
	private compare = false;
	private periodTotal = false;
	private factsOnly = false;
	private observedAt?: number | undefined;
	private readonly checkResult = (status: "verified" | "mismatch" | "incomplete") => {
		if (status === "mismatch") this.log.trace.mismatch = true;
		this.log.trace.result = status;
	};
	private async analyze(
		job: GenerationJob,
		route: Routed,
		latest: ConversationSnapshot["messages"][number],
	) {
		const db = this.env.DB;
		const answer = (answer: string) => preparedTurn({ answer }, latest.speaker);
		if (!db || !this.canReadFamilyData(job, latest.speaker))
			return answer("家族の資産を照会できる送信元を確認できませんでした。");
		const month = targetMonth(latest.text, {
			at: latest.occurredAt,
			resolvedMonth: this.monthly === null ? null : this.monthly?.month,
			detail: route.need !== "analysis",
		});
		if (!month) return answer("どの月のカード利用を見直しますか？ 明細の再送は不要です。");
		const panel = assetPanel(db, job.groupId);
		this.log.tool("read_family_assets");
		this.log.evidence("read_family_assets", "selected");
		const data = await spendingAdvice(panel, month, this.checkResult).catch(() => undefined);
		if (!data) {
			this.checkResult("incomplete");
			this.log.evidence("read_family_assets", "failed");
			this.store.reviews.assetResult(latest.id, "failed");
			return answer("カード集計の取得に失敗しました。登録の有無は未確認です。再送は不要です。");
		}
		this.log.evidence("read_family_assets", "returned");
		const resumed =
			this.monthly && reviewMonth(latest.text, { at: latest.occurredAt }) === undefined;
		this.store.reviews.assetResult(latest.id, data.empty ? "empty" : "available", {
			month,
			view: "spending",
			origin: resumed && this.monthly ? this.monthly.origin : latest.id,
		});
		if (!data.registered)
			return answer(`${month}のカード明細は未登録です。利用月と請求月が異なる場合があります。`);
		if (data.empty)
			return answer(
				`${month}の登録済みカード明細は0件です。利用月と請求月が違う場合は前後の月も確認できます。`,
			);
		this.analysis = data;
		// Keep the resolved purpose when the topic was chosen before its source was known.
		this.log.trace.purpose = route.need ?? this.log.trace.purpose;

		const response = await this.prepareReply(job, {
			...route,
			intent: undefined,
			advice: true,
			mode: "read",
		});
		if (!response?.generated) return response;
		this.log.evidence("read_family_assets", "included");

		return preparedTurn(
			{
				read: async () =>
					(await data.current())
						? data.checkedAnswer(response.answer, () => {
								this.log.trace.ungrounded = true;
							})
						: "確認中に明細が更新されました。最新の集計で再確認が必要です。",
			},
			latest.speaker,
		);
	}
	private readCards(
		job: GenerationJob,
		route: Routed,
		latest: ConversationSnapshot["messages"][number],
	) {
		this.compare = route.need === "compare_periods";
		this.periodTotal = route.need === "period_total";
		this.factsOnly = route.need === "resume_card" || (route.need === "card" && !!this.monthly);
		if (this.factsOnly) this.spendingDetail = true;
		if (!this.canReadFamilyData(job, latest.speaker))
			return preparedTurn(
				{ answer: "家族の資産を照会できる送信元を確認できませんでした。" },
				latest.speaker,
			);
		return this.prepareInquiry(job, latest, "spending");
	}
	async prepareAnswer(job: GenerationJob, input: Routed) {
		const route = this.resolveGoal(input, job);
		// Identifying spending doesn't select a single month or a comparison.
		// Let the read planner decide before the single-month shortcut can run.
		const current = route.snapshot.messages.at(-1);
		if (
			route.intent === "spending" &&
			!route.need &&
			current &&
			adjacentMonths(current.text, current.occurredAt) &&
			canResume(route)
		)
			return this.prepareRequest(job, { ...route, intent: undefined, mode: "read" });
		return this.prepareRequest(job, route);
	}
	private bindSources(job: GenerationJob, route: Routed) {
		this.directed = route.mode !== "suggest";
		this.localOnly ||= route.need === "local" || route.external === "local";
		const latest = route.snapshot.messages.at(-1);
		this.namedOnly = route.external === "named";
		this.canSearch = () => !!latest && this.permitWeb(route, latest.id);
		this.monthly = this.resolveMonthly(route, job);
		const origin = this.monthly?.origin;
		this.observedAt = origin
			? route.snapshot.messages.find((m) => m.id === origin && m.role === "user")?.occurredAt
			: undefined;
		this.spendingDetail = route.spendingDetail || !!this.monthly;
		// A follow-up asking for the underlying numbers should not add unrelated
		// advice or an unrequested simulation to the answer.
		this.factsOnly =
			!!this.monthly &&
			((route.intent === "spending" && !route.spendingDetail) ||
				route.resume?.purpose === "resume_card") &&
			!route.advice &&
			!route.need;
	}
	private async prepareRequest(job: GenerationJob, route: Routed) {
		const { snapshot, mode, proposeJob, clarification } = route;
		this.bindSources(job, route);
		const latest = snapshot.messages.at(-1);
		if (!latest) return;
		if (clarification)
			return preparedTurn({ answer: clarification, question: route.asksTarget }, latest.speaker);

		if (proposeJob) return this.suggest(snapshot);
		if (isCardAdvice(route)) return this.analyze(job, route, latest);
		if (needsCardRead(route)) return this.readCards(job, route, latest);
		const inquiry = directIntent(route.intent);
		if (inquiry) return this.prepareInquiry(job, latest, inquiry);
		const reply = await this.prepareReply(job, route);
		if (this.requestedAnalysis && reply?.generated)
			return this.analyze(job, { ...route, need: "analysis" }, latest);
		if (this.assetRead && reply?.generated)
			return preparedTurn({ read: this.assetRead }, latest.speaker);
		if (reply?.generated && this.isolatedAnswer(reply.operation))
			return preparedTurn({ answer: this.documentQuestion ?? reply.answer }, latest.speaker);
		if (mode !== "suggest" && reply && this.isPlainAnswer(reply.generated, reply))
			return this.correctPlain(reply, latest, route.intent === "once");
		return reply;
	}
	private isolatedAnswer(op: TurnPlan["operation"]) {
		// A separate proposal was fixed before the calendar was read. No model
		// can select another operation from calendar or public content.
		const frozen = op && "withLookup" in op && op.withLookup;
		return (this.usedCalendar && !frozen) || this.documentStamp !== undefined;
	}
	private correctPlain(
		reply: ReturnType<typeof preparedTurn>,
		latest: ConversationSnapshot["messages"][number],
		classifiedOnce: boolean,
	) {
		const correction = this.searchCorrection(reply.answer);
		if (correction)
			return preparedTurn(
				{ answer: correction, question: Boolean(this.env.TAVILY_API_KEY?.trim()) },
				latest.speaker,
			);
		const reminder = correctReminderClaim(latest.text, reply.answer, Date.now(), classifiedOnce);
		if (reminder) return preparedTurn({ answer: reminder }, latest.speaker, true);
		return reply;
	}
	private searchCorrection(text: string) {
		if (this.searched || !unsupportedSearchStatus(text)) return;
		this.correctedSearch = true;
		return this.env.TAVILY_API_KEY?.trim()
			? "今回はWeb検索を実行していません。調べたい対象や条件を教えてください。"
			: "Web検索の接続設定がないため、検索できません。";
	}
	private questionForJob(job: GenerationJob) {
		return job.followupId ? this.questions.get(job.followupId, Date.now()) : undefined;
	}
	private async noticeReply(group: string, latest: string) {
		if (!this.notice) return;
		const topic = this.store.threads.anchor(latest);
		const day = topic && this.store.threads.collectionDay(topic, this.notice, Date.now());
		if (day) return currentCollectionReply(this.env, group, day, this.canSearch);
	}
	private async prepareReply(job: GenerationJob, route: Routed) {
		this.notice = route.notice;
		const { snapshot, mode } = route;
		const latest = snapshot.messages.at(-1);
		if (!latest) return;
		const owner = latest.speaker;
		const followup = this.questionForJob(job);

		let stage: FailureCode = "conversation_context_failed";
		try {
			this.deadline ??= Date.now() + 120_000;
			const deadline = this.deadline;
			const improvement = await this.prepareImprovement(
				job,
				route,
				deadline,
				latest,
				!!followup?.improvement,
			);
			if (improvement) return improvement;
			if (privateLinks(latest.text, this.env.MCP_RESOURCE).length)
				return preparedTurn(
					{ answer: "認証用・非公開のリンクは外部で開きません。公開記事のURLを送ってください。" },
					owner,
				);
			if (
				route.intent === "read_link" &&
				documentLink(latest.text, this.env.MCP_RESOURCE) === undefined
			) {
				stage = "conversation_link_failed";

				const result = await this.readConversationLink(
					latest.text,
					followup?.text ?? this.quoted(job),
					snapshot,
				);
				return preparedTurn(
					{ answer: result.text, choices: result.choices, question: result.question },
					owner,
				);
			}
			const local = await this.noticeReply(job.groupId, latest.id);
			if (local) return preparedTurn({ answer: local.text }, owner);
			const context = await this.conversationInput(job, snapshot, latest, followup);
			if (this.env.DB) {
				stage = "conversation_tool_failed";
				return preparedTurn(await this.planDirect(job, route, context, deadline), owner);
			}
			stage = "conversation_answer_failed";
			const reply = await this.readAnswer(job, context, route, deadline);
			return preparedTurn(
				{ answer: reply.text, choices: reply.choices, question: reply.question },
				owner,
			);
		} catch (error) {
			this.log.failure(
				error instanceof MessageTooLongError ? "conversation_message_too_long" : stage,
			);
			if (mode === "suggest") return;
			this.log.trace.failure ??= stage === "conversation_link_failed" ? "read" : "answer";
			this.rateLimited = isRateLimit(error);
			const label = {
				conversation_context_failed: "会話の準備",
				conversation_link_failed: "リンクの読み取り",
				conversation_tool_failed: "回答生成・ツール",
				conversation_answer_failed: "回答生成",
			}[stage];
			return {
				...preparedTurn({ answer: this.log.notice(generationFailure(error), label) }, owner),
				generated: false,
			};
		}
	}
	private researchRows(id: string) {
		const topic = this.store.threads.anchor(id);
		this.topic = topic;
		if (!topic) return [];
		return this.store.threads.jobs
			.list(topic)
			.slice(0, 10)
			.map(({ id, goal, status, version, available, workflow, checked, last }) => ({
				id,
				goal,
				status,
				version,
				document: this.store.threads.jobs.documents.reference(id),
				next: status === "scheduled" ? new Date(available).toISOString() : null,
				...(workflow ? { progress: progress(workflow, checked) } : {}),
				checked,
				last: last.slice(0, 180),
			}));
	}
	private async readAnswer(
		job: GenerationJob,
		context: BuildInput,
		route: Routed,
		deadline: number,
	) {
		const { snapshot, mode } = route;
		const latest = snapshot.messages.at(-1);
		if (!latest) throw new Error("Missing latest message");
		const tools = mode === "suggest" ? [] : this.referenceTools(snapshot, job, route);
		const input = context(tools.length ? [readToolsPrompt] : []);
		return parseReplyChoices(
			await this.generator(Math.max(1, deadline - Date.now()), tools).generate(input),
		);
	}

	private async prepareImprovement(
		job: GenerationJob,
		route: Routed,
		deadline: number,
		latest: ConversationSnapshot["messages"][number],
		resume: boolean,
	) {
		if (!this.env.DB || this.localOnly || route.mode !== "respond") return;
		const { snapshot, improvement } = route;
		const request = improvementSpecification(latest.text);
		if (!request && !resume && !improvement) return;
		if (
			resume &&
			(improvement === "withdraw" ||
				(latest.id.startsWith("postback:") && latest.text === "選択した回答: 今回は不要"))
		)
			return preparedTurn({ answer: "今回の改善相談はここで終了します。" }, latest.speaker);
		if (improvement === "ask" && !request && !resume)
			return preparedTurn(
				{
					operation: {
						action: "clarify",
						resumeImprovement: true,
						question: `${assistantNames.name}の動作を変えたいですか？ どんな場面でどう動くとよいか教えてください。`,
						choices: ["改善を相談する", "今回は不要"],
					},
				},
				latest.speaker,
			);
		const { key, investigation } = this.quotedInvestigation(
			improvement === "investigate",
			job.quotedMessageId,
		);
		if (improvement === "investigate" && !investigation)
			return preparedTurn(
				{ answer: "調査提案の有効期限または設定を確認してください。" },
				latest.speaker,
			);
		this.log.tool("propose_improvement");
		const operation = await this.consult(job, snapshot, deadline, true, investigation);
		if (key && operation.action === "improve") operation.specification += `\n検証対象: ${key}`;
		return preparedTurn({ operation }, latest.speaker);
	}
	private quotedInvestigation(accepted: boolean, lineId?: string) {
		const now = Date.now();
		const key =
			accepted && lineId && this.env.GH_IMPROVEMENT_TOKEN
				? this.store.reviews.investigationKey(lineId, now)
				: undefined;
		const investigation = investigationRequest(
			accepted,
			() => key,
			() => (lineId ? this.store.reviews.investigationHint(lineId, now) : undefined),
		);
		return { key, investigation };
	}
	private async readConversationLink(
		latest: string,
		quote: string | undefined,
		snapshot: ConversationSnapshot,
	) {
		if (!this.canSearch())
			return {
				text: "外部送信の条件がそろわないため、リンク先を開いていません。",
				choices: [],
				question: false,
			};
		return readLink(
			latest,
			recentContext(snapshot, quote),
			this.env.TAVILY_API_KEY?.trim()
				? createTavilyPageReader(this.env.TAVILY_API_KEY.trim())
				: undefined,
			this.generator(30_000),
			async () => {
				if (!(await this.reserve()) || !this.canSearch()) return false;
				this.log.tool("read_link");
				return true;
			},
			this.log,
		);
	}

	private async profileContext(group: string) {
		const profiles = this.env.DB ? await createFamilyProfiles(this.env.DB).list(group) : [];
		return profiles.map(({ speaker, names, pending, version }) => ({
			speaker,
			names,
			pending,
			version,
		}));
	}

	private quoted(job: GenerationJob) {
		return job.quotedMessageId ? this.store.outgoing(job.quotedMessageId, Date.now()) : undefined;
	}
	private async prepareInquiry(
		job: GenerationJob,
		latest: ConversationSnapshot["messages"][number],
		intent: Exclude<
			NonNullable<Routed["intent"]>,
			"remember" | "once" | "read_link" | "preferences"
		>,
	) {
		const db = this.env.DB;
		if (intent === "leave_home" && db) {
			const p = await briefingSettings(db, job.groupId).load();
			return preparedTurn({ answer: departure(p, latest.text) }, latest.speaker);
		}
		if (intent === "leave_home") return;
		const plan = await directInquiry(intent, {
			assets: async (view) => {
				const tool = this.assetTool(job, latest);
				if (!tool) return;
				await tool.read({ view });
				if (this.assetRead) return { read: this.assetRead };
			},
			forget:
				db && latest.speaker !== "unknown"
					? async () => {
							this.log.tool("list_memories");
							const now = Date.now();
							return proposeRemoval(
								await createLongTermMemory(db).list(job.groupId, now),
								latest,
								now,
							);
						}
					: undefined,
			memory: db
				? async () => {
						this.log.tool("list_memories");
						return memoryInventory(
							scopedFacts(
								await createLongTermMemory(db).list(job.groupId, Date.now()),
								latest.speaker,
								Date.now(),
							),
							1,
						);
					}
				: undefined,
			search: Boolean(this.env.TAVILY_API_KEY?.trim()),
			calendar: Boolean(db && providers(this.env).google),
		});
		if (!plan) return;
		this.memoryRead = intent === "memories" || intent === "forget";
		this.preview = plan.operation?.action === "finance_preview";
		return preparedTurn(plan, latest.speaker);
	}
	private assetTool(
		job: GenerationJob,
		latest: ConversationSnapshot["messages"][number],
		analyze?: () => void,
	) {
		if (!this.env.DB || !this.canReadFamilyData(job, latest.speaker)) return;
		const context = {
			at: latest.occurredAt,

			resolvedMonth: this.monthly === null ? null : this.monthly?.month,
			detail: this.spendingDetail,
			check: this.checkResult,
			compare: this.compare,
			periodTotal: this.periodTotal,
			factsOnly: this.factsOnly,
			observedAt: this.factsOnly ? this.observedAt : undefined,
		};
		return familyAssetQuery(
			this.env.DB,
			job.groupId,
			latest.text,
			(commit) => {
				this.assetRead = async () => {
					this.log.tool("read_family_assets");
					this.log.evidence("read_family_assets", "selected");
					const result = await commit();
					this.log.evidence("read_family_assets", "direct");
					return result;
				};
			},
			(result, target) => {
				const resumed =
					this.monthly && reviewMonth(latest.text, { at: latest.occurredAt }) === undefined;
				const origin = resumed && this.monthly ? this.monthly.origin : latest.id;
				this.store.reviews.assetResult(latest.id, result, target && { ...target, origin });
			},
			context,
			analyze,
		);
	}
	private referenceTools(
		snapshot: ConversationSnapshot,
		job: GenerationJob,
		route: Routed,
	): ReadTool[] {
		const latest = snapshot.messages.at(-1);
		if (!latest) return [];
		const tools = this.historyTools(snapshot, latest.occurredAt);
		const { DB: db, CF_VERSION_METADATA: release } = this.env;
		if (
			db &&
			release?.id &&
			latest.speaker !== "unknown" &&
			job.groupId === this.env.LINE_ALLOWED_GROUP_ID?.trim()
		)
			tools.push({
				name: "review_improvements",
				description:
					"この秘書の対応漏れの再発・自動改善依頼・反映状況の確認。単独で使う。新規依頼や変更はしない。",
				answerOnly: true,
				read: async () => {
					const requests = await automaticRequests(db, job.groupId, release.id);
					if (this.store.meta().revision !== snapshot.revision) throw Error("Stale review");
					this.usedHistory = true;
					return JSON.stringify(
						improvementSummary(this.store.reviews.repeatedIssues(Date.now(), release.id), requests),
					);
				},
			});
		const asset = this.assetTool(job, latest, this.analysisSelection(route));
		if (asset) tools.push(this.analysis ? analysisTool(asset, this.analysis.output) : asset);
		const calendar = sharedCalendar(this.env, job.groupId, latest.speaker, (check) => {
			this.calendarCurrent = check;
		});
		const onCalendarRead = () => {
			if (this.store.meta().revision !== snapshot.revision) throw Error("Stale request");
			this.usedCalendar = true;
		};
		const now = Date.now();
		if (job.groupId === this.env.LINE_ALLOWED_GROUP_ID?.trim())
			tools.push(calendarAccessTool(calendar, now, onCalendarRead));
		if (calendar && this.env.DB)
			tools.push(
				calendarTool(
					calendar,
					createReminderRepository(this.env.DB),
					job.groupId,
					latest.text,
					now,
					onCalendarRead,
				),
			);
		const thread = this.topic;
		if (thread && latest.speaker !== "unknown") {
			const jobs = this.store.threads.jobs;
			const db = this.env.DB;
			const reminders =
				db && this.canReadFamilyData(job, latest.speaker)
					? () => createReminderRepository(db).list(job.groupId)
					: undefined;
			tools.push(
				savedDocumentTool(
					jobs.documents,
					{
						text: latest.text,
						thread,
						link: documentAddress(latest.text, this.env.MCP_RESOURCE),
						reminders,
						monthly: !!this.monthly,
						quote: job.quotedMessageId,
					},
					(ask) => {
						if (this.store.meta().revision !== snapshot.revision) throw Error("Stale request");
						this.documentStamp = jobs.spaces.stamp();
						this.documentQuestion = ask;
					},
				),
			);
		}
		return tools;
	}
	private historyTools(snapshot: ConversationSnapshot, before: number): ReadTool[] {
		return conversationTools(this.store, before).map((tool) => ({
			...tool,
			read: async (args) => {
				this.usedHistory = true;
				const result = await tool.read(args);
				if (this.store.meta().revision !== snapshot.revision) throw Error("Stale history");
				return result;
			},
		}));
	}
	private async planDirect(
		job: GenerationJob,
		route: Routed,
		context: BuildInput,
		deadline: number,
	): Promise<TurnPlan> {
		const { snapshot, requireApproval } = route;
		const passiveSuggestion = route.mode === "suggest";
		const { readOnly, required, allowRecovery } = readPolicy(
			route,
			!!this.analysis,
			this.inheritedReads,
		);
		const { DB: db, AI: ai, AI_GATEWAY_ID: gateway } = this.env;
		const latest = snapshot.messages.at(-1);
		if (!db || !ai || !gateway || !latest || latest.role !== "user")
			throw new Error("Invalid agent context");
		const referencesOnly = passiveSuggestion || readOnly;
		const titles = referencesOnly
			? []
			: this.store.threads.jobs.spaces
					.list(0)
					.slice(0, 5)
					.map((s) => s.title);
		const { instructions, planning } = planningPrompts(readOnly, route);
		const web = this.webEnabled(route);
		if (web && !referencesOnly && !this.analysis && !this.blockExternalTools())
			planning.push(combinedPrompt);
		const planningInput = context(planning, titles);
		const calendar = referencesOnly
			? undefined
			: calendarChanges(this.env, job.groupId, latest.speaker);
		return planToolTurn({
			references: {
				prior: this.priorItems,
				capture: (rows) => {
					this.candidates = rows;
				},
			},
			onRead: (name) => {
				if (inventory(name)) this.reads.add(name);
			},
			requiredRead: required,
			allowRecovery,
			settings: route.intent === "preferences",
			readOnly,
			monthly: !!this.analysis,
			onRegistration: (event, result) => this.store.reviews.registration(event, result),
			calendar: calendar
				? (intent) => {
						this.calendarProposal = true;
						return calendar.propose(latest.id, intent, (check) => {
							this.calendarCurrent = check;
						});
					}
				: undefined,
			passiveSuggestion,
			requireApproval,
			allowRemember: route.intent === "remember",
			historyTools: passiveSuggestion
				? this.historyTools(snapshot, latest.occurredAt)
				: this.referenceTools(snapshot, job, route),
			log: this.log,
			db,
			ai,
			gateway,
			latest,
			deadline,
			input: planningInput,
			group: job.groupId,
			event: job.eventId,
			localOnly: this.blockExternalTools(),
			...(web
				? {
						relatedFacts: this.searchFacts(route, job),
						search: (reads, plan) =>
							this.searchAnswer(
								context(
									plan.withProposal
										? [
												...instructions,
												"登録はアプリが別途確認する。登録を報告・質問せず調査結果だけを答える。",
											]
										: instructions,
								),
								deadline,
								route,
								job,
								reads,
								plan,
							),
					}
				: {}),
			allowImprovement:
				!job.passive && (!requireApproval || !job.followupId || Boolean(this.quoted(job))),
			consult: (propose) => this.consult(job, snapshot, deadline, propose),
			proposeRule: (rule) => proposeRule(db, job.groupId, latest.id, rule),
			remember: (text) =>
				rememberText(
					this.store,
					{
						eventId: job.eventId,
						messageId: latest.id,
						speaker: latest.speaker,
						occurredAt: latest.occurredAt,
					},
					text,
					job.groupId,
					Date.now(),
					createLongTermMemory(db),
				),
		});
	}
	private consult(
		job: GenerationJob,
		snapshot: ConversationSnapshot,
		deadline: number,
		propose: boolean,
		investigation?: string,
	) {
		const quote =
			this.quoted(job) ??
			(job.followupId ? this.questions.get(job.followupId, Date.now())?.text : undefined);
		return consultSource(
			investigation ?? snapshot.messages.at(-1)?.text ?? "",
			investigation ? "" : recentContext(snapshot, quote),
			propose,
			createSourceRepository(),
			{
				generate: (request) => this.generator(Math.max(1, deadline - Date.now())).generate(request),
			},
		);
	}
	private async conversationInput(
		job: GenerationJob,
		snapshot: ConversationSnapshot,
		latest: ConversationSnapshot["messages"][number],
		followup: { text: string } | undefined,
	): Promise<BuildInput> {
		const profileContext = await this.profileContext(job.groupId);
		const facts =
			this.env.DB && !this.store.pendingMemoryDeletions().length
				? await createLongTermMemory(this.env.DB).list(job.groupId, Date.now())
				: [];
		const selected: { text: string; subject: string; expiresAt: unknown }[] = [];
		const terms = [latest.text, ...(this.analysis?.merchants ?? [])].join(" ");
		// The prior request only supplements the current subject within this thread.
		const jobs = this.researchRows(latest.id);
		const prior =
			this.topic &&
			snapshot.messages
				.slice(0, -1)
				.reverse()
				.find((m) => m.role === "user" && this.store.threads.anchor(m.id) === this.topic);
		for (const fact of relevantMemories(
			facts,
			terms,
			latest.speaker,
			Date.now(),
			prior ? prior.text : "",
		)) {
			const next = { text: fact.text, subject: fact.subject, expiresAt: fact.expiresAt };
			if (contextSize(JSON.stringify([...selected, next])) > 1800) break;
			selected.push(next);
		}
		this.relatedFacts = selected.filter((f) => f.subject === "family").map((f) => f.text);
		const quote = followup?.text ?? this.quoted(job);
		const now = Date.now();
		return (instructions, spaces = []) =>
			buildContext(
				snapshot,
				now,
				{
					profiles: profileContext,
					facts: selected,
					...(quote ? { quotedBotMessage: Array.from(quote).slice(0, 2000).join("") } : {}),
				},
				{
					jobs,
					spaces,
					required: this.analysis?.output,
					instructions: this.analysis
						? [
								...instructions,
								'今回は取得済みのカード集計を使う。金額は集計の値と試算だけを使用する。gap=readなら訂正後の集計でfollowupの依頼まで完了する。未確定の公開店名を調べると分類を進められる場合、まずsearch_webを引数なしで1回だけ呼ぶ。対象の選択は自動。分類提案や仮の残額を答える場合は {"estimate":true,"recommendations":[{"id":0,"category":"候補または保留","reason":"判断の根拠","include":true}]} のJSONのみ。idは今回のshopsから選ぶ。家族の記憶に業種や品目があれば優先し、既存の提案と今回の補足を照合し、仮に分類する分だけinclude=true、保留はfalse。estimateは残額の試算が必要なときだけtrue。説明は過去に示した案と出典を照合し、候補や保留にした具体的な理由を示す。試算中の補足なら前案と合わせてincludeを更新しestimate=true。金額はアプリで再計算する。',
							]
						: this.spendingDetail
							? [...instructions, monthlyReadPrompt]
							: instructions,
				},
			);
	}
	private searchConditions(
		snapshot: ConversationSnapshot,
		job: GenerationJob,
		latest: ConversationSnapshot["messages"][number],
	) {
		if (!this.topic || latest.speaker === "unknown") return [];
		const messages = snapshot.messages;
		const quote = job.quotedMessageId ?? precedingExchange(messages)?.reply.id;
		if (!quote && !job.followupId) return [];
		const source = this.store.threads.requestForReply(this.topic, quote, job.followupId);
		const previous: string[] = [];
		let index = messages.findIndex((m) => m.id === source);
		while (index >= 0 && previous.length < 4) {
			const m = messages[index];
			if (!m || m.speaker !== latest.speaker) break;
			previous.unshift(m.text.slice(0, 600));
			if (!m.id.startsWith("postback:")) break;
			const pair = precedingExchange(messages.slice(index - 2, index + 1));
			if (!pair || this.store.threads.replyThread(pair.user.id, pair.reply.id) !== this.topic)
				break;
			index -= 2;
		}
		return previous;
	}
	private publicContext(route: Routed, job: GenerationJob) {
		if (this.analysis) return { monthly: true, advice: true, merchants: this.analysis.merchants };
		if (this.hasReports) return { monthly: route.advice, advice: route.advice };
		if (route.mode === "suggest" || job.quotedMessageId || this.notice || !this.topic) return;
		const pair = precedingExchange(route.snapshot.messages);
		if (!pair || this.store.threads.replyThread(pair.user.id, pair.reply.id) !== this.topic) return;
		if (!pair.reply.id.startsWith("answer:")) return;
		return {
			priorAnswer: Array.from(pair.reply.text).slice(0, 1600).join(""),

			advice: route.advice,
		};
	}
	// Use only delivered answers still present in this thread snapshot. Search
	// selectors with a fixed public name can see the prior answer, not the query provider.
	private checkedAnswers(route: Routed, fixed: boolean) {
		const ids = this.checkedIds;
		if (!ids?.length) return;
		if (!fixed) return [];
		return route.snapshot.messages
			.filter((m) => m.role === "assistant" && ids.includes(m.id))
			.slice(-2)
			.map((m) => Array.from(m.text).slice(0, 900).join(""));
	}
	private searchInput(
		input: GenerationInput,
		reads: import("../application/agent/run-agent").ReadEvidence[],
	) {
		if (!this.analysis) return input;
		const output = this.analysis.output;
		if (!reads.some((r) => r.name === "read_family_assets"))
			reads.push({ name: "read_family_assets", output });
		return { ...input, messages: input.messages.filter((m) => m.content !== output) };
	}
	// Only expose an approved forecast label, never the household's location fields.
	private async forecastArea(group: string) {
		if (!this.env.DB) return;
		const zone = weatherScope(await briefingSettings(this.env.DB, group).load());
		if (zone && Object.hasOwn(zones, zone)) return zone;
	}
	private async lookupSource(group: string, forecastArea?: boolean) {
		const day =
			this.topic && this.notice
				? this.store.threads.collectionDay(this.topic, this.notice, Date.now())
				: undefined;
		const forecast = forecastArea ? await this.forecastArea(group) : undefined;
		if (forecastArea && !forecast)
			return {
				text: "天気を確認する地域を教えてください。市区町村だけで大丈夫です。",
				choices: [],
				question: true,
			};
		if (forecast && day)
			return { text: "収集日と天気のどちらを確認しますか？", choices: [], question: true };
		return { day, forecast };
	}
	private async searchAnswer(
		input: GenerationInput,
		deadline: number,
		route: Routed,
		job: GenerationJob,
		reads: import("../application/agent/run-agent").ReadEvidence[],
		plan: import("../application/agent/run-agent").SearchPlan,
	) {
		const { snapshot } = route;
		this.searched = true;
		this.log.evidence("search_web", "selected");
		const latest = snapshot.messages.at(-1);
		if (!latest) throw Error("Missing search request");
		const source = await this.lookupSource(job.groupId, plan.forecastArea);
		if (source.text !== undefined) {
			this.log.trace.lookup = "sourceNeeded";
			return source;
		}
		const { day, forecast } = source;
		const previous = day
			? [`練馬区 ごみ・資源 収集日程 ${day}`]
			: this.searchConditions(snapshot, job, latest);
		const generator = {
			generate: (request: typeof input) =>
				this.generator(Math.max(1, deadline - Date.now())).generate(request),
		};
		const webAllowed = () =>
			this.permitWeb(route, latest.id, "selected") &&
			snapshot.revision === this.store.meta().revision;
		const local =
			day && !this.review
				? await holidayReference(this.env, job.groupId, day, this.canSearch)
				: undefined;
		const key = this.env.TAVILY_API_KEY?.trim();
		if (!key) throw Error("Missing search configuration");
		let included = false;
		const result = await answerWithSearch(
			this.searchInput(input, reads),
			generator,
			{
				search: async (query) => {
					if (this.analysis && !(await this.analysis.current())) throw Error("Selection changed");
					if (plan.subject && !(await reads.find((r) => r.name === "list_memories")?.current?.()))
						throw Error("Memory changed");
					if (!webAllowed()) throw Error("External restriction");
					this.log.tool("search_web");
					if (forecast)
						return forecastSource(
							forecast,
							this.env.DB,
							job.groupId,
							async () => (await this.forecastArea(job.groupId)) === forecast && webAllowed(),
						);
					return createTavilyWebSearch(key).search(query);
				},
			},
			async () => {
				if (!webAllowed()) return false;
				if (local || forecast) return true;
				const reserved = await this.reserve();
				if (!reserved) this.log.unavailable("search");
				return reserved;
			},
			Date.now(),
			{
				previous: this.hasReports ? [] : previous,
				constraints: this.review?.texts,
				checked: this.checkedAnswers(route, !!plan.subject || !!this.analysis),
				latest: latest.text,
				...this.publicContext(route, job),
				namedOnly: this.namedOnly,
				compare: !this.namedOnly && !!this.analysis?.merchants[1],
				subject: plan.subject,
				unresolved: plan.unresolved,
				forecast: !!forecast,
				onResolution: (result) => {
					this.log.trace.lookup = result;
				},
				onMiss: (position) => {
					this.log.trace.miss = position;
				},
				onSelection: (requested, selected) => {
					this.log.trace.selection = { requested, selected };
				},
				onEvidence: (stage) => {
					if (stage === "included") included = true;
					this.log.evidence("search_web", stage);
				},
			},
			day
				? {
						read: async (url) => {
							if (!this.canSearch()) throw Error("External restriction");
							this.log.tool("search_web");
							return local ?? createTavilyPageReader(key).read(url);
						},
					}
				: undefined,
			{
				reads,
				...(this.analysis ? { assess: this.analysis.assess } : {}),
				included: (body) => {
					this.searchBody = body;
					for (const item of reads)
						this.log.evidence(item.name, item.unavailable ? "failed" : "included");
				},
			},
		);
		if (!forecast || !included) return result;
		if ((await this.forecastArea(job.groupId)) !== forecast)
			return { text: "天気の設定が変わりました。最新の地域で再確認が必要です。", choices: [] };
		return { ...result, text: `設定地域（${zones[forecast][3]}）\n${result.text}` };
	}
}
function retryRead(route: Routed, kind: string) {
	// A new, explicit read or simulation takes priority over any unfinished request.
	if (route.need && route.need !== "previous_result") return false;
	const prior = route.resume;
	if (!prior || prior.gap !== "read" || prior.kind !== kind || route.clarification) return false;
	const latest = route.snapshot.messages.at(-1);
	if (!latest || latest.speaker === "unknown") return false;
	if (!prior.month) return !!inventory(kind) && route.continues;
	// A failed late-bound read may only have a generic purpose. The actual
	// unanswered request is still present in the pinned followup message.
	return (
		reviewMonth(latest.text, { at: latest.occurredAt }) === prior.month &&
		(route.correction === true || ["analysis", "resume_analysis", "local"].includes(prior.purpose))
	);
}
function directIntent(intent: Routed["intent"]) {
	if (
		intent !== "remember" &&
		intent !== "once" &&
		intent !== "read_link" &&
		intent !== "preferences"
	)
		return intent;
}
function usesPreviousResult(route: Routed) {
	return (
		((route.advice || route.external === "named") && !route.need) ||
		route.need === "previous_result"
	);
}
function implicitPeriod(latest: ConversationSnapshot["messages"][number] | undefined) {
	return latest && reviewMonth(latest.text, { at: latest.occurredAt }) === undefined;
}
function needsCardRead(route: Routed) {
	return (
		canResume(route) &&
		["card", "compare_periods", "resume_card", "period_total"].includes(route.need ?? "")
	);
}
function readPolicy(route: Routed, analysis: boolean, inherited?: string[]) {
	const allowRecovery = recoverable(route) && !analysis;
	const required = allowRecovery ? (requiredRead(route) ?? inherited) : undefined;
	return { readOnly: route.mode === "read" || !!required, required, allowRecovery };
}
function recoverable(route: Routed) {
	return !route.intent && canResume(route);
}
function canResume(route: Routed) {
	return (
		route.mode !== "suggest" &&
		(!route.intent || route.intent === "spending") &&
		!route.improvement &&
		!route.notice
	);
}
function requiredRead(route: Routed) {
	return inventory(route.need ?? "");
}
function isCardAdvice(route: Routed) {
	if (!canResume(route)) return false;
	return route.need === "analysis" || route.need === "resume_analysis" || route.need === "local";
}
function analysisTool(tool: ReadTool, output: string): ReadTool {
	return {
		name: tool.name,
		description: "今回の対象月のカード集計を再確認。取得済み。",
		parametersJsonSchema: {
			type: "object",
			properties: { view: { type: "string", enum: ["spending"] } },
			required: ["view"],
			additionalProperties: false,
		},
		async read(args) {
			if (args?.view !== "spending" || Object.keys(args).length !== 1)
				throw Error("Unexpected view");
			return output;
		},
	};
}
function unsupportedSearchStatus(text: string) {
	return /(?:Web検索|ウェブ検索|新しい検索|検索機能|検索サービス)(?:が|は|を)?(?:今は|現在|一時的に|今なら|今であれば|利用|使用|実行|使え|使える|復旧|でき|出来|停止|障害|不具合|不可能|可能){1,6}(?:ません|ない|なかった|ます|しました|です|中)/iu.test(
		text,
	);
}
function isRateLimit(error: unknown) {
	return error instanceof AiUsageLimitError && error.status === 429;
}
function generationFailure(error: unknown) {
	if (error instanceof MessageTooLongError)
		return "メッセージが長いため、内容を分けて送ってください。";
	if (error instanceof AiUsageLimitError)
		return error.status === 429
			? "AIのリクエストが制限されました。少し待ってから、もう一度お試しください。"
			: "AIの利用設定を確認してください。";
	return "今は回答を作れませんでした。少し待ってから、もう一度話しかけてください。";
}
export function preparedTurn(plan: TurnPlan, owner: string, reconfirm = false) {
	if (plan.read && (plan.commit || plan.operation)) throw Error("Conflicting read and change");
	return {
		reconfirm,
		answer: plan.answer ?? "",
		choices: plan.choices ?? [],
		question: plan.question,
		generated: true,
		operation: plan.operation,
		read: plan.read,
		commit: plan.commit,
		listVersion: plan.listVersion ?? 0,
		owner,
	};
}
