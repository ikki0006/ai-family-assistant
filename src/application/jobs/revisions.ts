import { describePlan } from "../../domain/jobs/research";
import type { DocumentRef } from "../../domain/jobs/workflow";
import { confirmOptions } from "../conversation/confirmation";

import type { ReplyChoice, ResearchAction } from "../ports/quick-reply";
import type { RevisionCandidate } from "../ports/spaces";

export type RevisionRequest = Extract<ResearchAction, { plan: unknown }>;
export function revisionTerm(text: string, term: string, quote?: string) {
	if (term === "直前") return !quote && /直前|さっき|今の|この資料/.test(text);
	return (
		!!term && text.normalize("NFKC").toLowerCase().includes(term.normalize("NFKC").toLowerCase())
	);
}

export function revisionRequest(request: RevisionRequest, update: DocumentRef): RevisionRequest {
	const { revise, once, space, ...plan } = request.plan;
	return { ...request, plan: { ...plan, update } };
}

export function revisionChoices(request: RevisionRequest, rows: RevisionCandidate[]) {
	const options: { label: string; choice: ReplyChoice }[] = rows.map((row, i) => ({
		label: `${i + 1}を選ぶ`,
		choice: { kind: "revision", request: revisionRequest(request, row.update) },
	}));
	options.push({ label: "キャンセル", choice: { kind: "research", request, approve: false } });
	return {
		text: [
			"更新する資料を選んでください。次に変更内容を確認します。",
			...rows.map(
				(r, i) =>
					`${i + 1}. ${r.space} ／ ${r.title}（第${r.update.version}版・#${r.update.key.slice(0, 8)}）`,
			),
		].join("\n"),
		options,
	};
}

export function revisionApproval(
	request: RevisionRequest,
	row: RevisionCandidate,
	changed = false,
) {
	const bound = revisionRequest(request, row.update);
	const prefix = changed
		? "元の版が変わったため更新を止めました。最新版から改めて確認してください。\n"
		: "";
	const action = request.plan.steps
		? "更新します"
		: "起点に、重要な変化があった回だけ調査結果と出典を末尾に自動追記します。期間中の追記は毎回の承認なしで行い、他の改訂が入ったら停止します";
	const text = `${prefix}「${row.title}」第${row.update.version}版を${action}。\nスペース「${row.space}」・資料 #${row.update.key.slice(0, 8)}\n${describePlan(bound.plan)}\nこの内容で進めますか？`;
	return { text, options: researchMenuOptions(bound, row.update.space) };
}

function researchMenuOptions(request: RevisionRequest, space?: string) {
	return confirmOptions(request.plan.steps ? "更新する" : "自動追記を承認", (approve) => ({
		kind: "research",
		request,
		approve,
		...(space ? { filed: space } : {}),
	}));
}
