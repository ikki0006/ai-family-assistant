import type { ReplyChoice } from "../ports/quick-reply";
import type { ResearchApprovalStore, ResearchCatalog } from "../ports/research-approval";
import { revisionApproval } from "./revisions";
import { type Menu, destinations } from "./spaces";

type Choice = Extract<ReplyChoice, { kind: "research" | "revision" | "destinations" }>;
export type ResearchChoice = Choice | Extract<ReplyChoice, { kind: "space" }>;

function review(
	choice: Exclude<Choice, { kind: "destinations" }>,
	docs: ResearchCatalog["documents"],
): Menu | undefined {
	const { request } = choice;
	if (!("plan" in request) || !request.plan.update?.space) return;
	const ref = request.plan.update;
	const [row] = docs.search("", ref.key);
	if (!row || row.update.space !== ref.space)
		return { text: "保存先または資料が削除されました。資料一覧を確認してください。" };
	const changed = ref.version !== row.update.version || ref.parent !== row.update.parent;
	if (changed && request.plan.restore)
		return { text: "最新版が変わりました。版履歴を確認してから復元を依頼し直してください。" };
	if (changed || choice.kind === "revision") return revisionApproval(request, row, changed);
}

function confirm(
	jobs: ResearchApprovalStore,
	choice: Extract<Choice, { kind: "research" }>,
	thread: string,
	now: number,
) {
	const { request, destination, filed } = choice;
	if ("cancel" in request)
		return jobs.cancel(request.cancel, request.version)
			? "調査を停止しました。"
			: "状態が変わりました。もう一度確認してください。";
	const { plan, source, retry } = request;
	if (plan.update && jobs.spaces.existing(plan.update.key)?.id !== filed)
		return "保存先が変わりました。確認し直してください。";
	return retry
		? jobs.retryRevision(thread, source, retry, plan, now)
		: jobs.create(
				thread,
				source,
				plan,
				now,
				destination,
				request.proactive ? "assistant" : "family",
			);
}

// The caller runs the final check and write in a single transaction.
export function resolveResearchChoice(
	jobs: ResearchApprovalStore,
	choice: Choice,
	thread: string,
	now: number,
): Menu {
	if (choice.kind === "destinations")
		return destinations(jobs.spaces, choice.request, choice.offset);
	if (choice.kind === "research" && !choice.approve) {
		if ("plan" in choice.request && choice.request.proactive) jobs.dismiss(thread, now);
		return { text: "調査の変更はありません。" };
	}
	const menu = review(choice, jobs.documents);
	if (menu) return menu;
	if (choice.kind === "revision") return { text: "この確認は無効です。もう一度依頼してください。" };
	return { text: confirm(jobs, choice, thread, now) };
}
