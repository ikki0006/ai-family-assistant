import { describePlan, validPlan } from "../../domain/jobs/research";
import type { ResearchAction } from "../ports/quick-reply";
import type { ResearchCatalog } from "../ports/research-approval";
import type { RevisionCandidate } from "../ports/spaces";
import { type RevisionRequest, revisionApproval, revisionChoices, revisionTerm } from "./revisions";
import { type Menu, researchMenu } from "./spaces";

interface Context {
	thread: string;
	latestText: string;
	// undefined means no link, null means an invalid or ambiguous link.
	link: string | null | undefined;
	quote: string | undefined;
	searchAvailable: boolean;
	now: number;
}
const unavailable = {
	text: "更新する保存済み資料を特定できませんでした。どの資料を更新しますか？ 資料名か家族用Webの資料リンクと、変更内容を教えてください。",
};
export const invalidResearch: Menu = {
	text: "対象の調査や開始日時を確認して、もう一度お知らせください。",
};

function candidates(request: RevisionRequest, rows: RevisionCandidate[]): Menu {
	const first = rows[0];
	if (!first) return unavailable;
	if (rows.length > 5)
		return {
			text: "候補が6件以上あります。資料名をもう少し詳しく指定するか、資料リンクを送ってください。",
		};
	return rows.length === 1 ? revisionApproval(request, first) : revisionChoices(request, rows);
}

function findRevision(
	request: RevisionRequest,
	docs: ResearchCatalog["documents"],
	context: Context,
): Menu | undefined {
	const { plan } = request;
	if (request.proactive || !(plan.revise || plan.update)) return;
	const { link, quote, thread } = context;
	const key = link === undefined && quote ? docs.quoted(quote) : link;
	if (!plan.revise && key === undefined) return;
	if (key && plan.update?.key === key && docs.target(thread, plan.update)) return;
	const term = plan.revise ?? "";
	if (key === null) return unavailable;
	if (key) return candidates(request, docs.search(term, key));
	return searchRevision(request, docs, context, term);
}
function searchRevision(
	request: RevisionRequest,
	docs: ResearchCatalog["documents"],
	{ thread, quote, latestText }: Context,
	term: string,
) {
	if (term === "直前")
		return quote ? unavailable : candidates(request, docs.search("", undefined, { thread }));
	if (!revisionTerm(latestText, term)) return unavailable;
	return candidates(request, docs.search(term));
}

function planMenu(
	request: RevisionRequest,
	catalog: ResearchCatalog,
	{ thread, now }: Context,
): Menu {
	const { plan } = request;
	if (!validPlan(plan, now)) return invalidResearch;
	let title = "";
	let bound = request;
	if (plan.update) {
		const target = catalog.documents.target(thread, plan.update);
		if (!target) return invalidResearch;
		// Bind a copy to the parent identity: a deleted version number can be reused.
		const update = {
			...plan.update,
			parent: target.job,
			...(target.space ? { space: target.space } : {}),
		};
		bound = { ...request, plan: { ...plan, update } };
		title = `「${target.goal}」第${target.revision}版を更新します。\n`;
	}
	const text = `${title}${describePlan(bound.plan)}\nこの内容で進めますか？`;
	return researchMenu(
		catalog.spaces,
		bound,
		text,
		plan.update ? catalog.spaces.existing(plan.update.key) : undefined,
	);
}

export function proposeResearch(
	request: ResearchAction,
	catalog: ResearchCatalog,
	context: Context,
): Menu {
	if ("cancel" in request) {
		const target = catalog
			.list(context.thread)
			.find(
				(j) =>
					j.id === request.cancel &&
					j.version === request.version &&
					["scheduled", "running", "waiting"].includes(j.status),
			);
		return target
			? researchMenu(catalog.spaces, request, `「${target.goal}」の調査を停止しますか？`)
			: invalidResearch;
	}
	const { plan } = request;
	if (
		!context.searchAvailable &&
		(plan.steps?.some((step) => step.kind === "search") || (!plan.steps && plan.revise))
	)
		return { text: "外部検索の設定が必要です。" };
	return findRevision(request, catalog.documents, context) ?? planMenu(request, catalog, context);
}
