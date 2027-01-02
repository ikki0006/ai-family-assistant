import { answerWithSearch } from "../application/conversation/answer-with-search";
import { contextSize } from "../application/conversation/build-context";

import { precedingExchange } from "../application/conversation/continuation";
import type { GenerationInput } from "../application/conversation/conversation";
import type { ConversationSnapshot } from "../application/conversation/conversation";
import type { spendingAdvice } from "./assets";

import type { GenerationJob } from "../application/ports/generation-queue";
import { weatherScope, zones } from "../domain/proactive/weather";
import { briefingSettings } from "../infrastructure/persistence/d1/briefings";
import { createTavilyPageReader } from "../infrastructure/search/tavily-page-reader";
import { createTavilyWebSearch } from "../infrastructure/search/tavily-web-search";
import type { AcceptedTurn } from "./accept-turn";
import { forecastSource } from "./weather";

import type { SessionConversationStore } from "../infrastructure/memory/session-conversation-store";
import type { ConversationLog } from "../infrastructure/observability/diagnostics";
import type { Bindings } from "./create-app";
export type LookupDependencies = {
	env: Bindings;
	log: ConversationLog;
	store: SessionConversationStore;

	generator: (timeoutMs: number) => import("../application/ports/text-generator").TextGenerator;
	reserve: () => Promise<boolean>;
};

export function publicLookup(
	{ env, store, log, reserve, generator }: LookupDependencies,
	route: AcceptedTurn,
	monthly: { origin: string } | null | undefined,
	analysis: Awaited<ReturnType<typeof spendingAdvice>> | undefined,
	relatedFacts: string[],
	onSearch: () => void,
) {
	const { localOnly, notice, thread: topic } = route;
	const key = env.TAVILY_API_KEY?.trim();
	const namedOnly = route.external === "named";
	const hasReports = route.periodRows.length > 0;
	let checkedIds: string[] | undefined;
	let review: { ids: string[]; texts: string[] } | undefined;
	function permitWeb(route: AcceptedTurn, source: string, stage?: "plan" | "selected") {
		const scope = store.reviews.externalScope(route.thread, source);
		if (route.tentative || !scope || scope.policy !== route.external || scope.missing.length)
			return false;
		if (stage === "plan") checkedIds = scope.searched;
		if (stage === "selected" && scope.searched.some((id) => !checkedIds?.includes(id)))
			return false;
		return allowed(scope, stage);
	}
	function allowed(
		scope: NonNullable<ReturnType<typeof store.reviews.externalScope>>,
		stage?: "plan" | "selected",
	) {
		if (scope.review.length && (!stage || !sameReview(scope.review, route, stage))) return false;
		if (scope.policy === "named") return permitNamed(route, [...scope.limits, ...scope.review]);
		if (localOnly || scope.limits.length || scope.policy === "reuse_only") return false;
		if (!stage && scope.policy === "reuse" && scope.searched.length) return false;
		return !!scope.review.length || ["normal", "reuse"].includes(scope.policy);
	}
	function sameReview(ids: string[], route: AcceptedTurn, stage: "plan" | "selected") {
		if (review)
			return ids.length === review.ids.length && ids.every((id) => review?.ids.includes(id));
		if (stage !== "plan") return false;
		const messages = route.snapshot.messages.filter((m) => m.role === "user" && ids.includes(m.id));
		if (messages.length !== ids.length || route.snapshot.revision !== store.meta().revision)
			return false;
		const texts = messages.map((m) => m.text);
		if (contextSize(JSON.stringify(texts)) > 5000) return false;
		review = { ids, texts };
		return true;
	}
	function permitNamed(route: AcceptedTurn, limits: string[]) {
		const { messages } = route.snapshot;
		const owner = messages.at(-1)?.speaker;
		const origin = monthly?.origin;
		if (
			!owner ||
			owner === "unknown" ||
			!origin ||
			analysis?.merchants.length !== 1 ||
			route.job.quotedMessageId
		)
			return false;
		const name = analysis.merchants[0];
		const request = messages.find((m) => m.id === origin);
		if (!name || !request?.text.normalize("NFKC").includes(name.normalize("NFKC"))) return false;
		return [origin, ...limits].every((id) =>
			messages.some((m) => m.id === id && m.speaker === owner),
		);
	}

	function webEnabled(route: AcceptedTurn) {
		const latest = route.snapshot.messages.at(-1);
		return !!latest && !!env.TAVILY_API_KEY?.trim() && permitWeb(route, latest.id, "plan");
	}
	function searchFacts(route: AcceptedTurn, job: GenerationJob) {
		return !route.refersBack ||
			analysis ||
			notice ||
			hasReports ||
			route.resume ||
			job.quotedMessageId
			? []
			: relatedFacts;
	}
	function publicContext(route: AcceptedTurn, job: GenerationJob) {
		if (analysis) return { monthly: true, advice: true, merchants: analysis.merchants };
		if (hasReports) return { monthly: route.advice, advice: route.advice };
		if (route.mode === "suggest" || job.quotedMessageId || notice || !topic) return;
		const pair = precedingExchange(route.snapshot.messages);
		if (!pair || store.threads.replyThread(pair.user.id, pair.reply.id) !== topic) return;
		if (!pair.reply.id.startsWith("answer:")) return;
		return {
			priorAnswer: Array.from(pair.reply.text).slice(0, 1600).join(""),

			advice: route.advice,
		};
	}
	// Use only delivered answers still present in this thread snapshot. Search
	// selectors with a fixed public name can see the prior answer, not the query provider.
	function checkedAnswers(route: AcceptedTurn, fixed: boolean) {
		const ids = checkedIds;
		if (!ids?.length) return;
		if (!fixed) return [];
		return route.snapshot.messages
			.filter((m) => m.role === "assistant" && ids.includes(m.id))
			.slice(-2)
			.map((m) => Array.from(m.text).slice(0, 900).join(""));
	}
	function searchInput(
		input: GenerationInput,
		reads: import("../application/agent/run-agent").ReadEvidence[],
	) {
		if (!analysis) return input;
		const output = analysis.output;
		if (!reads.some((r) => r.name === "read_family_assets"))
			reads.push({ name: "read_family_assets", output });
		return { ...input, messages: input.messages.filter((m) => m.content !== output) };
	}
	// Only expose an approved forecast label, never the household's location fields.
	async function loadForecastArea(group: string) {
		if (!env.DB) return;
		const zone = weatherScope(await briefingSettings(env.DB, group).load());
		if (zone && Object.hasOwn(zones, zone)) return zone;
	}
	async function lookupSource(group: string, forecastArea?: boolean) {
		const day =
			topic && notice ? store.threads.collectionDay(topic, notice, Date.now()) : undefined;
		const forecast = forecastArea ? await loadForecastArea(group) : undefined;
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
	async function validateSources(
		reads: import("../application/agent/run-agent").ReadEvidence[],
		plan: import("../application/agent/run-agent").SearchPlan,
	) {
		if (analysis && !(await analysis.current())) throw Error("Selection changed");
		if (plan.subject && !(await reads.find((r) => r.name === "list_memories")?.current?.()))
			throw Error("Memory changed");
	}
	async function searchAnswer(
		input: GenerationInput,
		deadline: number,
		route: AcceptedTurn,
		job: GenerationJob,
		reads: import("../application/agent/run-agent").ReadEvidence[],
		plan: import("../application/agent/run-agent").SearchPlan,
	) {
		const { snapshot } = route;
		onSearch();
		log.evidence("search_web", "selected");
		const latest = snapshot.messages.at(-1);
		if (!key || !latest) throw Error("Missing search configuration");
		const source = await lookupSource(job.groupId, plan.forecastArea);
		if (source.text !== undefined) {
			log.trace.lookup = "sourceNeeded";
			return source;
		}
		const { day, forecast } = source;
		const previous = day
			? [`練馬区 ごみ・資源 収集日程 ${day}`]
			: searchConditions(store, topic, snapshot, job, latest);
		const client = {
			generate: (request: typeof input) =>
				generator(Math.max(1, deadline - Date.now())).generate(request),
		};
		const webAllowed = () =>
			permitWeb(route, latest.id, "selected") && snapshot.revision === store.meta().revision;

		let included = false;
		const result = await answerWithSearch(
			searchInput(input, reads),
			client,
			{
				search: async (query) => {
					await validateSources(reads, plan);
					if (forecast && (await loadForecastArea(job.groupId)) !== forecast)
						throw Error("Weather area changed");
					if (!webAllowed()) throw Error("External restriction");
					log.tool("search_web");
					if (forecast) return forecastSource(forecast, env.DB, job.groupId);
					return createTavilyWebSearch(key).search(query);
				},
			},
			async () => {
				if (!webAllowed()) return false;
				if (forecast) return true;
				const reserved = await reserve();
				if (!reserved) log.unavailable("search");
				return reserved;
			},
			Date.now(),
			{
				previous: hasReports ? [] : previous,
				constraints: review?.texts,
				checked: checkedAnswers(route, !!plan.subject || !!analysis),
				latest: latest.text,
				...publicContext(route, job),
				namedOnly,
				compare: !namedOnly && !!analysis?.merchants[1],
				subject: plan.subject,
				unresolved: plan.unresolved,
				forecast: !!forecast,
				onResolution: (result) => {
					log.trace.lookup = result;
				},
				onMiss: (position) => {
					log.trace.miss = position;
				},
				onSelection: (requested, selected) => {
					log.trace.selection = { requested, selected };
				},
				onEvidence: (stage) => {
					if (stage === "included") included = true;
					log.evidence("search_web", stage);
				},
			},
			day
				? {
						read: async (url) => {
							if (!webAllowed()) throw Error("External restriction");
							log.tool("search_web");
							return createTavilyPageReader(key).read(url);
						},
					}
				: undefined,
			{
				reads,
				...(analysis ? { assess: analysis.assess } : {}),
				included: () => {
					for (const item of reads)
						log.evidence(item.name, item.unavailable ? "failed" : "included");
				},
			},
		);
		return withArea(result, forecast, included, job.groupId);
	}
	async function withArea(
		result: Awaited<ReturnType<typeof answerWithSearch>>,
		forecast: Awaited<ReturnType<typeof loadForecastArea>>,
		included: boolean,
		group: string,
	) {
		if (!forecast || !included) return result;
		if ((await loadForecastArea(group)) !== forecast)
			return { text: "天気の設定が変わりました。最新の地域で再確認が必要です。", choices: [] };
		return { ...result, text: `設定地域（${zones[forecast][3]}）\n${result.text}` };
	}
	return { searchAnswer, searchFacts, webEnabled, permitWeb };
}

function searchConditions(
	store: LookupDependencies["store"],
	topic: string,
	snapshot: ConversationSnapshot,
	job: GenerationJob,
	latest: ConversationSnapshot["messages"][number],
) {
	if (!topic || latest.speaker === "unknown") return [];
	const messages = snapshot.messages;
	const quote = job.quotedMessageId ?? precedingExchange(messages)?.reply.id;
	if (!quote && !job.followupId) return [];
	const source = store.threads.requestForReply(topic, quote, job.followupId);
	const previous: string[] = [];
	let index = messages.findIndex((m) => m.id === source);
	while (index >= 0 && previous.length < 4) {
		const m = messages[index];
		if (!m || m.speaker !== latest.speaker) break;
		previous.unshift(m.text.slice(0, 600));
		if (!m.id.startsWith("postback:")) break;
		const pair = precedingExchange(messages.slice(index - 2, index + 1));
		if (!pair || store.threads.replyThread(pair.user.id, pair.reply.id) !== topic) break;
		index -= 2;
	}
	return previous;
}
