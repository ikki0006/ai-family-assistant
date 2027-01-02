import { calendarAccessTool, calendarTool } from "../application/agent/calendar";
import { conversationTools } from "../application/agent/conversation-tools";
import type { TurnPlan } from "../application/agent/run-agent";
import { savedDocumentTool } from "../application/agent/saved-document";
import { inventory } from "../application/agent/verified-reply";
import {
	MessageTooLongError,
	buildContext,
	contextSize,
	recentContext,
} from "../application/conversation/build-context";
import type { GenerationInput } from "../application/conversation/conversation";
import type { PendingQuestions } from "../infrastructure/memory/pending-questions";

import type { ConversationSnapshot } from "../application/conversation/conversation";
import { readLink } from "../application/conversation/read-link";
import { consultSource } from "../application/improvements/consult-source";
import { improvementSpecification } from "../application/improvements/handle-improvement";
import {
	improvementSummary,
	investigationRequest,
} from "../application/improvements/investigation";
import type { spendingAdvice } from "./assets";
import { calendarChanges } from "./calendar-changes";
import { documentAddress, documentLink, privateLinks } from "./document-link";
import { sharedCalendar } from "./shared-calendar";

import { relevantMemories } from "../application/memory/memory-commands";
import { rememberText } from "../application/memory/remember-text";
import { providers } from "../infrastructure/google-calendar/oauth";
type BuildInput = (instructions: string[], spaces?: string[]) => GenerationInput;
import type { GenerationJob } from "../application/ports/generation-queue";
import type { ReadTool } from "../application/ports/read-tools";
import { AiUsageLimitError } from "../application/ports/text-generator";
import { assistantNames } from "../application/prompts/identity";
import { monthlyReadPrompt } from "../application/prompts/read-tools";
import { planningPrompts } from "../application/prompts/tool-agent";
import type { FailureCode } from "../core/diagnostics";
import { progress } from "../domain/jobs/workflow";
import { departure } from "../domain/proactive/home";
import { correctReminderClaim } from "../domain/reminders/review";
import { type Candidate, displayedOrder } from "../domain/threads/delivered-order";
import { createSourceRepository } from "../infrastructure/github/source-repository";
import { briefingSettings } from "../infrastructure/persistence/d1/briefings";
import { createFamilyProfiles } from "../infrastructure/persistence/d1/family-profiles";
import { automaticRequests } from "../infrastructure/persistence/d1/improvement-repository";
import { createLongTermMemory } from "../infrastructure/persistence/d1/long-term-memory";
import { createReminderRepository } from "../infrastructure/persistence/d1/reminders";
import { createTavilyPageReader } from "../infrastructure/search/tavily-page-reader";
import type { AcceptedTurn } from "./accept-turn";
import { currentCollectionReply } from "./collection-check";
import { planToolTurn } from "./plan-tool-turn";

import { assetEvidence } from "./asset-evidence";
import { proposeRule } from "./memory-rules";
import { suggestJob } from "./suggest-job";
type TurnDependencies = import("./public-lookup").LookupDependencies & {
	questions: PendingQuestions;
};
import { publicLookup } from "./public-lookup";
export function conversationTurn(deps: TurnDependencies, route: AcceptedTurn) {
	const { env, store, questions, log, generator, reserve } = deps;
	const { job, snapshot, notice, thread: topic, localOnly, prior: priorItems, purpose } = route;
	const latest = snapshot.messages.at(-1);
	if (!latest || latest.role !== "user") throw Error("Missing request");
	const message = latest;
	const owner = latest.speaker;
	const directed = route.mode !== "suggest";
	const reads = new Set<string>();
	let candidates: Candidate[] = [];
	const assets =
		env.DB && directed && canReadFamilyData(job, latest.speaker)
			? assetEvidence(env.DB, store, log, route, latest, purpose)
			: undefined;
	const known = assets?.view
		? { kind: "read" as const, name: assets.tool.name, args: { view: assets.view } }
		: knownRequest(purpose);
	const monthly = assets?.period;
	const spendingDetail = assets?.detail;
	let loaded: Awaited<ReturnType<NonNullable<typeof assets>["load"]>>;
	let analysis: Awaited<ReturnType<typeof spendingAdvice>> | undefined;
	let relatedFacts: string[] = [];
	let usedHistory = false;
	let usedCalendar = false;
	let calendarProposal = false;
	let searched = false;
	let correctedSearch = false;
	let rateLimited = false;
	let calendarCurrent: (() => Promise<boolean>) | undefined;
	let documentStamp: number | undefined;
	let documentQuestion: string | undefined;
	const memoryRead = purpose === "memories" || purpose === "forget";
	const preview = purpose === "help" || purpose === "finish" || purpose === "draft";
	const lookup = () =>
		publicLookup(deps, route, monthly, analysis, relatedFacts, () => {
			searched = true;
		});
	const canSearch = () => lookup().permitWeb(route, latest.id);
	function rememberTargets(
		reply: string,
		source: string,
		operation: boolean,
		text: string,
		generated: boolean,
	) {
		if (generated && !operation && directed && !rateLimited)
			store.reviews.rememberTargets(
				reply,
				source,
				reads,
				localOnly,
				displayedOrder(text, candidates),
			);
		if ((!operation || searched) && directed && (generated || route.resume))
			store.reviews.rememberPoint(reply, source, log.trace, route.resume);
	}
	function isPlainAnswer(generated: boolean, plan: ReturnType<typeof preparedTurn>) {
		return generated && !plan.operation && !plan.commit && !plan.read && !referenceOnly();
	}
	function referenceOnly() {
		return (
			memoryRead ||
			usedHistory ||
			usedCalendar ||
			calendarProposal ||
			documentStamp !== undefined ||
			preview ||
			!!assets?.tool.finalRead?.()
		);
	}
	async function sourcesCurrent() {
		return (!calendarCurrent || (await calendarCurrent())) && documentIsCurrent();
	}

	function documentIsCurrent() {
		return documentStamp === undefined || store.threads.jobs.spaces.stamp() === documentStamp;
	}
	async function suggest(snapshot: ConversationSnapshot) {
		const latest = snapshot.messages.at(-1);
		if (!latest || latest.speaker === "unknown") return;
		const plan = await suggestJob(env, log, snapshot.messages);
		if (plan)
			return preparedTurn(
				{
					operation: { action: "research", request: { plan, source: latest.id, proactive: true } },
				},
				latest.speaker,
			);
	}
	function canReadFamilyData(job: GenerationJob, speaker: string) {
		return !!env.DB && speaker !== "unknown" && job.groupId === env.LINE_ALLOWED_GROUP_ID?.trim();
	}

	async function prepareAnswer() {
		const { mode, proposeJob, clarification } = route;
		const latest = message;
		if (clarification)
			return preparedTurn({ answer: clarification, question: route.asksTarget }, latest.speaker);
		if (proposeJob) return suggest(snapshot);
		const reply = await prepareReply(job, route);
		if (!reply?.generated) return reply;
		if (loaded?.finish) return preparedTurn({ read: loaded.finish(reply.answer) }, latest.speaker);

		if (mode !== "suggest" && isPlainAnswer(reply.generated, reply))
			return correctPlain(reply, latest, purpose === "once");
		return reply;
	}
	function correctPlain(
		reply: ReturnType<typeof preparedTurn>,
		latest: ConversationSnapshot["messages"][number],
		classifiedOnce: boolean,
	) {
		const correction = searchCorrection(reply.answer);
		if (correction)
			return preparedTurn(
				{ answer: correction, question: Boolean(env.TAVILY_API_KEY?.trim()) },
				latest.speaker,
			);
		const reminder = correctReminderClaim(latest.text, reply.answer, Date.now(), classifiedOnce);
		if (reminder) return preparedTurn({ answer: reminder }, latest.speaker, true);
		return reply;
	}
	function searchCorrection(text: string) {
		if (searched || !unsupportedSearchStatus(text)) return;
		correctedSearch = true;
		return env.TAVILY_API_KEY?.trim()
			? "今回はWeb検索を実行していません。調べたい対象や条件を教えてください。"
			: "Web検索の接続設定がないため、検索できません。";
	}
	function questionForJob(job: GenerationJob) {
		return job.followupId ? questions.get(job.followupId, Date.now()) : undefined;
	}
	async function noticeReply(group: string, latest: string) {
		if (!notice) return;
		const topic = store.threads.anchor(latest);
		const day = topic && store.threads.collectionDay(topic, notice, Date.now());
		if (day) return currentCollectionReply(env, group, day);
	}
	async function prepareReply(job: GenerationJob, route: AcceptedTurn) {
		const { snapshot, mode } = route;
		const latest = message;
		const followup = questionForJob(job);

		let stage: FailureCode = "conversation_context_failed";
		try {
			const deadline = Date.now() + 120_000;
			const improvement = await prepareImprovement(
				job,
				route,
				deadline,
				latest,
				!!followup?.improvement,
			);
			if (improvement) return improvement;
			stage = "conversation_link_failed";
			const link = await attachedLink(followup?.text);
			if (link) return link;
			stage = "conversation_context_failed";
			const local = await noticeReply(job.groupId, latest.id);
			if (local) return preparedTurn({ answer: local.text }, owner);
			loaded = await assets?.load();
			if (loaded?.answer)
				return preparedTurn({ answer: loaded.answer, question: loaded.question }, owner);
			analysis = loaded?.data;
			const context = await conversationInput(job, snapshot, latest, followup);
			stage = "conversation_tool_failed";
			const plan = await selectTools(job, route, context, deadline);
			return preparedTurn(documentQuestion ? { answer: documentQuestion } : plan, owner);
		} catch (error) {
			return failed(error, stage, mode);
		}
	}
	function failed(
		error: unknown,
		stage: "conversation_context_failed" | "conversation_link_failed" | "conversation_tool_failed",
		mode: string,
	) {
		log.failure(error instanceof MessageTooLongError ? "conversation_message_too_long" : stage);
		if (mode === "suggest") return;
		log.trace.failure ??= stage === "conversation_link_failed" ? "read" : "answer";
		rateLimited = isRateLimit(error);
		const label = {
			conversation_context_failed: "会話の準備",
			conversation_link_failed: "リンクの読み取り",
			conversation_tool_failed: "回答生成・ツール",
		}[stage];
		return {
			...preparedTurn({ answer: log.notice(generationFailure(error), label) }, owner),
			generated: false,
		};
	}
	async function attachedLink(followup?: string) {
		const latest = message;
		if (privateLinks(latest.text, env.MCP_RESOURCE).length)
			return preparedTurn(
				{ answer: "認証用・非公開のリンクは外部で開きません。公開記事のURLを送ってください。" },
				owner,
			);
		if (purpose === "read_link" && documentLink(latest.text, env.MCP_RESOURCE) === undefined) {
			const result = await readConversationLink(latest.text, followup ?? quoted(job), snapshot);
			return preparedTurn(
				{ answer: result.text, choices: result.choices, question: result.question },
				owner,
			);
		}
	}
	function researchRows(id: string) {
		const topic = store.threads.anchor(id);

		if (!topic) return [];
		return store.threads.jobs
			.list(topic)
			.slice(0, 10)
			.map(({ id, goal, status, version, available, workflow, checked, last }) => ({
				id,
				goal,
				status,
				version,
				document: store.threads.jobs.documents.reference(id),
				next: status === "scheduled" ? new Date(available).toISOString() : null,
				...(workflow ? { progress: progress(workflow, checked) } : {}),
				checked,
				last: last.slice(0, 180),
			}));
	}
	async function prepareImprovement(
		job: GenerationJob,
		route: AcceptedTurn,
		deadline: number,
		latest: ConversationSnapshot["messages"][number],
		resume: boolean,
	) {
		if (!env.DB || localOnly || route.mode !== "respond") return;
		const { snapshot, improvement } = route;
		const request = improvementSpecification(latest.text);
		if (!request && !resume && !improvement) return;
		const response = improvementQuestion(resume, improvement, !!request);
		if (response) return response;
		const { key, investigation } = quotedInvestigation(
			improvement === "investigate",
			job.quotedMessageId,
		);
		if (improvement === "investigate" && !investigation)
			return preparedTurn(
				{ answer: "調査提案の有効期限または設定を確認してください。" },
				latest.speaker,
			);
		log.tool("propose_improvement");
		const operation = await consult(job, snapshot, deadline, true, investigation);
		if (key && operation.action === "improve") operation.specification += `\n検証対象: ${key}`;
		return preparedTurn({ operation }, latest.speaker);
	}
	function improvementQuestion(
		resume: boolean,
		improvement: AcceptedTurn["improvement"],
		request: boolean,
	) {
		const latest = message;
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
	}
	function quotedInvestigation(accepted: boolean, lineId?: string) {
		const now = Date.now();
		const key =
			accepted && lineId && env.GH_IMPROVEMENT_TOKEN
				? store.reviews.investigationKey(lineId, now)
				: undefined;
		const investigation = investigationRequest(
			accepted,
			() => key,
			() => (lineId ? store.reviews.investigationHint(lineId, now) : undefined),
		);
		return { key, investigation };
	}
	async function readConversationLink(
		latest: string,
		quote: string | undefined,
		snapshot: ConversationSnapshot,
	) {
		if (!canSearch())
			return {
				text: "外部送信の条件がそろわないため、リンク先を開いていません。",
				choices: [],
				question: false,
			};
		return readLink(
			latest,
			recentContext(snapshot, quote),
			env.TAVILY_API_KEY?.trim() ? createTavilyPageReader(env.TAVILY_API_KEY.trim()) : undefined,
			generator(30_000),
			async () => {
				if (!(await reserve()) || !canSearch()) return false;
				log.tool("read_link");
				return true;
			},
			log,
		);
	}

	async function loadProfiles(group: string) {
		const profiles = env.DB ? await createFamilyProfiles(env.DB).list(group) : [];
		return profiles.map(({ speaker, names, pending, version }) => ({
			speaker,
			names,
			pending,
			version,
		}));
	}

	function quoted(job: GenerationJob) {
		return job.quotedMessageId ? store.outgoing(job.quotedMessageId, Date.now()) : undefined;
	}
	function referenceTools(snapshot: ConversationSnapshot, job: GenerationJob): ReadTool[] {
		const latest = snapshot.messages.at(-1);
		if (!latest) return [];
		const tools = historyTools(snapshot, latest.occurredAt);
		const { DB: db, CF_VERSION_METADATA: release } = env;
		if (
			db &&
			release?.id &&
			latest.speaker !== "unknown" &&
			job.groupId === env.LINE_ALLOWED_GROUP_ID?.trim()
		)
			tools.push({
				name: "review_improvements",
				description:
					"この秘書の対応漏れの再発・自動改善依頼・反映状況の確認。単独で使う。新規依頼や変更はしない。",
				answerOnly: true,
				read: async () => {
					const requests = await automaticRequests(db, job.groupId, release.id);
					if (store.meta().revision !== snapshot.revision) throw Error("Stale review");
					usedHistory = true;
					return JSON.stringify(
						improvementSummary(store.reviews.repeatedIssues(Date.now(), release.id), requests),
					);
				},
			});
		const asset = loaded?.tool ?? assets?.tool;
		if (asset) tools.push(asset);
		calendarReads(tools);
		const thread = topic;
		if (thread && latest.speaker !== "unknown") {
			const jobs = store.threads.jobs;
			const db = env.DB;
			const reminders =
				db && canReadFamilyData(job, latest.speaker)
					? () => createReminderRepository(db).list(job.groupId)
					: undefined;
			tools.push(
				savedDocumentTool(
					jobs.documents,
					{
						text: latest.text,
						thread,
						link: documentAddress(latest.text, env.MCP_RESOURCE),
						reminders,
						monthly: !!monthly,
						quote: job.quotedMessageId,
					},
					(ask) => {
						if (store.meta().revision !== snapshot.revision) throw Error("Stale request");
						documentStamp = jobs.spaces.stamp();
						documentQuestion = ask;
					},
				),
			);
		}
		return tools;
	}
	function calendarReads(tools: ReadTool[]) {
		const latest = message;
		const calendar = sharedCalendar(env, job.groupId, latest.speaker, (check) => {
			calendarCurrent = check;
		});
		const onCalendarRead = () => {
			if (store.meta().revision !== snapshot.revision) throw Error("Stale request");
			usedCalendar = true;
		};
		const now = Date.now();
		if (job.groupId === env.LINE_ALLOWED_GROUP_ID?.trim())
			tools.push(calendarAccessTool(calendar, now, onCalendarRead));
		if (calendar && env.DB)
			tools.push(
				calendarTool(
					calendar,
					createReminderRepository(env.DB),
					job.groupId,
					latest.text,
					now,
					onCalendarRead,
				),
			);
	}
	function historyTools(snapshot: ConversationSnapshot, before: number): ReadTool[] {
		return conversationTools(store, before).map((tool) => ({
			...tool,
			read: async (args) => {
				usedHistory = true;
				const result = await tool.read(args);
				if (store.meta().revision !== snapshot.revision) throw Error("Stale history");
				return result;
			},
		}));
	}
	function improvementAllowed() {
		return !job.passive && (!route.requireApproval || !job.followupId || Boolean(quoted(job)));
	}
	function spaceTitles(exclude: boolean) {
		return exclude
			? []
			: store.threads.jobs.spaces
					.list(0)
					.slice(0, 5)
					.map((s) => s.title);
	}
	function referenceOnlyMode() {
		return route.mode === "read" || !!route.required || !!analysis;
	}
	async function selectTools(
		job: GenerationJob,
		route: AcceptedTurn,
		context: BuildInput,
		deadline: number,
	): Promise<TurnPlan> {
		const { snapshot, requireApproval } = route;
		const passiveSuggestion = route.mode === "suggest";
		const { required } = route;
		const readOnly = referenceOnlyMode();
		const { webEnabled, searchAnswer, searchFacts } = lookup();
		const { DB: db, AI: ai, AI_GATEWAY_ID: gateway } = env;
		const latest = message;
		if (!db || !ai || !gateway) throw new Error("Invalid agent context");
		const referencesOnly = passiveSuggestion || readOnly;
		const titles = spaceTitles(referencesOnly);
		const { instructions, planning } = planningPrompts(readOnly, {
			...route,
			intent: purpose,
			advice: route.advice || !!analysis,
		});
		const planningInput = context(planning, titles);
		const calendar = referencesOnly ? undefined : calendarChanges(env, job.groupId, latest.speaker);
		return planToolTurn({
			references: {
				prior: priorItems,
				capture: (rows) => {
					candidates = rows;
				},
			},
			onRead: (name) => {
				if (inventory(name)) reads.add(name);
			},
			requiredRead: required,
			capabilities: {
				search: !!env.TAVILY_API_KEY?.trim(),
				calendar: !!providers(env).google,
				departure: async () =>
					departure(await briefingSettings(db, job.groupId).load(), latest.text),
			},
			known,
			settings: purpose === "preferences",
			readOnly,
			monthly: !!analysis,
			onRegistration: (event, result) => store.reviews.registration(event, result),
			calendar: calendar
				? (intent) => {
						calendarProposal = true;
						return calendar.propose(latest.id, intent, (check) => {
							calendarCurrent = check;
						});
					}
				: undefined,
			passiveSuggestion,
			requireApproval,
			allowRemember: purpose === "remember",
			historyTools: passiveSuggestion
				? historyTools(snapshot, latest.occurredAt)
				: referenceTools(snapshot, job),
			log,
			db,
			ai,
			gateway,
			latest,
			deadline,
			input: planningInput,
			group: job.groupId,
			event: job.eventId,
			localOnly: localOnly && route.external !== "named",
			...(webEnabled(route)
				? {
						relatedFacts: searchFacts(route, job),
						search: (reads, plan) =>
							searchAnswer(context(instructions), deadline, route, job, reads, plan),
					}
				: {}),
			allowImprovement: improvementAllowed(),
			consult: (propose) => consult(job, snapshot, deadline, propose),
			proposeRule: (rule) => proposeRule(db, job.groupId, latest.id, rule),
			remember: (text) =>
				rememberText(
					store,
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
	function consult(
		job: GenerationJob,
		snapshot: ConversationSnapshot,
		deadline: number,
		propose: boolean,
		investigation?: string,
	) {
		const quote =
			quoted(job) ?? (job.followupId ? questions.get(job.followupId, Date.now())?.text : undefined);
		return consultSource(
			investigation ?? snapshot.messages.at(-1)?.text ?? "",
			investigation ? "" : recentContext(snapshot, quote),
			propose,
			createSourceRepository(),
			{
				generate: (request) => generator(Math.max(1, deadline - Date.now())).generate(request),
			},
		);
	}
	async function conversationInput(
		job: GenerationJob,
		snapshot: ConversationSnapshot,
		latest: ConversationSnapshot["messages"][number],
		followup: { text: string } | undefined,
	): Promise<BuildInput> {
		const profileContext = await loadProfiles(job.groupId);
		const facts = env.DB ? await createLongTermMemory(env.DB).list(job.groupId, Date.now()) : [];
		const selected: { text: string; subject: string; expiresAt: unknown }[] = [];
		const terms = [latest.text, ...(analysis?.merchants ?? [])].join(" ");
		for (const fact of relevantMemories(facts, terms, latest.speaker, Date.now())) {
			const next = { text: fact.text, subject: fact.subject, expiresAt: fact.expiresAt };
			if (contextSize(JSON.stringify([...selected, next])) > 1800) break;
			selected.push(next);
		}
		relatedFacts = selected.filter((f) => f.subject === "family").map((f) => f.text);
		const quote = followup?.text ?? quoted(job);
		const now = Date.now();
		const jobs = researchRows(latest.id);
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
					required: analysis?.output,
					instructions: analysis
						? [
								...instructions,
								'今回は取得済みのカード集計を使う。金額は集計の値と試算だけを使用する。gap=readなら訂正後の集計でfollowupの依頼まで完了する。未確定の公開店名を調べると分類を進められる場合、まずsearch_webを引数なしで1回だけ呼ぶ。対象の選択は自動。分類提案や仮の残額を答える場合は {"estimate":true,"recommendations":[{"id":0,"category":"候補または保留","reason":"判断の根拠","include":true}]} のJSONのみ。idは今回のshopsから選ぶ。家族の記憶に業種や品目があれば優先し、既存の提案と今回の補足を照合し、仮に分類する分だけinclude=true、保留はfalse。estimateは残額の試算が必要なときだけtrue。説明は過去に示した案と出典を照合し、候補や保留にした具体的な理由を示す。試算中の補足なら前案と合わせてincludeを更新しestimate=true。金額はアプリで再計算する。',
							]
						: spendingDetail
							? [...instructions, monthlyReadPrompt]
							: instructions,
				},
			);
	}

	return {
		prepareAnswer,
		sourcesCurrent,
		isPlainAnswer,
		rememberTargets,
		get correctedSearch() {
			return correctedSearch;
		},
		get rateLimited() {
			return rateLimited;
		},
	};
}
function knownRequest(purpose: AcceptedTurn["purpose"]) {
	switch (purpose) {
		case "tools":
		case "schedule_tools":
		case "memories":
		case "forget":
		case "leave_home":
		case "help":
		case "draft":
		case "finish":
			return { kind: purpose };
	}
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
