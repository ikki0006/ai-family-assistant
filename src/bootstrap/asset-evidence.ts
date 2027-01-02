import type { ReadTool } from "../application/ports/read-tools";
import type { SessionConversationStore } from "../infrastructure/memory/session-conversation-store";
import type { ConversationLog } from "../infrastructure/observability/diagnostics";
import type { AcceptedTurn } from "./accept-turn";
import {
	adjacentMonths,
	assetPanel,
	familyAssetQuery,
	spendingAdvice,
	targetMonth,
	verifiedMonth,
} from "./assets";
type Latest = AcceptedTurn["snapshot"]["messages"][number];
function previousPeriod(
	route: AcceptedTurn,
	latest: Latest,
	store: SessionConversationStore,
	implicit: boolean,
) {
	if (!route.reference) return route.refersBack ? null : undefined;
	const quote = route.job.quotedMessageId;
	const rows = route.periodRows;
	const correction = rows.findIndex((r) => r.corrected === 1);
	const period = verifiedMonth(
		correction < 0 ? rows : rows.slice(0, correction + 1),
		route.snapshot,
	);
	if (!period) return null;
	if (implicit && !quote && store.reviews.interrupted(route.thread, latest.id, rows[0]?.source))
		return null;
	if (route.resume?.gap === "read" && route.resume.month && period.month !== route.resume.month)
		return null;
	if (implicit) store.reviews.resuming(latest.id, period.origin);
	return period;
}
export function assetEvidence(
	db: D1Database,
	store: SessionConversationStore,
	log: ConversationLog,
	route: AcceptedTurn,
	latest: Latest,
) {
	const { purpose } = route;
	const at = latest.occurredAt;
	const implicit = route.period === undefined;
	const period = previousPeriod(route, latest, store, implicit);
	const origin = implicit && period ? period.origin : latest.id;
	const group = route.job.groupId;
	const factsOnly =
		purpose === "resume_card" ||
		(!!period &&
			(purpose === "card" || (purpose === "spending" && !route.advice && !route.detailRequested)));
	const detail = route.detailRequested || !!period || factsOnly;
	const check = (status: "verified" | "mismatch" | "incomplete") => {
		if (status === "mismatch") log.trace.mismatch = true;
		log.trace.result = status;
	};
	const context = {
		at,
		requested: route.period,
		check,
		detail,
		factsOnly,
		resolvedMonth: period === null ? null : period?.month,
		compare: purpose === "compare_periods",
		periodTotal: purpose === "period_total",
		observedAt: factsOnly
			? route.snapshot.messages.find((m) => m.role === "user" && m.id === origin)?.occurredAt
			: undefined,
	};
	let finalRead: (() => Promise<string>) | undefined;
	const tool = familyAssetQuery(
		db,
		group,
		latest.text,
		(commit) => {
			finalRead = async () => {
				log.tool("read_family_assets");
				log.evidence("read_family_assets", "selected");
				const result = await commit();
				log.evidence("read_family_assets", "direct");
				return result;
			};
		},
		(result, target) =>
			store.reviews.assetResult(latest.id, result, target && { ...target, origin }),
		context,
	);
	tool.finalRead = () => finalRead;
	const view = reportView(purpose, latest);
	return {
		tool,
		request: view ? { kind: "read" as const, name: tool.name, args: { view } } : undefined,
		detail,
		period,

		async load() {
			if (!["analysis", "resume_analysis", "local"].includes(purpose ?? "")) return;
			const month = targetMonth(latest.text, { ...context, detail: purpose !== "analysis" });
			if (!month)
				return {
					answer: "どの月のカード利用を見直しますか？ 明細の再送は不要です。",
					question: true,
				};
			log.tool(tool.name);
			log.evidence(tool.name, "selected");
			const data = await spendingAdvice(assetPanel(db, group), month, check).catch(() => undefined);
			if (!data) {
				check("incomplete");
				log.evidence(tool.name, "failed");
				store.reviews.assetResult(latest.id, "failed");
				return {
					answer: "カード集計の取得に失敗しました。登録の有無は未確認です。再送は不要です。",
				};
			}
			log.evidence(tool.name, "returned");
			store.reviews.assetResult(latest.id, data.empty ? "empty" : "available", {
				month,
				view: "spending",
				origin,
			});
			if (!data.registered)
				return {
					answer: `${month}のカード明細は未登録です。利用月と請求月が異なる場合があります。`,
				};
			if (data.empty)
				return {
					answer: `${month}の登録済みカード明細は0件です。利用月と請求月が違う場合は前後の月も確認できます。`,
				};
			return {
				data,
				tool: analysisTool(tool, data.output),
				finish: (answer: string) => {
					log.evidence(tool.name, "included");
					return async () =>
						(await data.current())
							? data.checkedAnswer(answer, () => {
									log.trace.ungrounded = true;
								})
							: "確認中に明細が更新されました。最新の集計で再確認が必要です。";
				},
			};
		},
	};
}
function reportView(purpose: string | undefined, latest: Latest) {
	if (purpose === "household") return purpose;
	if (purpose === "spending" && adjacentMonths(latest.text, latest.occurredAt)) return;
	if (
		["card", "compare_periods", "period_total", "resume_card", "spending"].includes(purpose ?? "")
	)
		return "spending";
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
