import { isVerificationStop, verificationStops } from "./document-edit";

export const conditionalReads = ["tasks", "reminders", "lists"] as const;
export type ConditionalRead = (typeof conditionalReads)[number];
export type DecisionStep = { kind: "decide"; purpose: string; options: ConditionalRead[] };
export type Verification = { condition: string; options: ConditionalRead[] };
export function verificationLabel(check: Verification) {
	const sources = check.options.map((name) => labels[name]);
	return `完了条件：${check.condition}${sources.length ? `（不足時のみ追加確認：${sources.join("・")}）` : ""}`;
}
const labels: Record<ConditionalRead, string> = {
	tasks: "家族のタスク",
	reminders: "家族の通知予定",
	lists: "共有リスト",
};
export type Step =
	| DecisionStep
	| { kind: "ask"; question: string; choices: string[] }
	| { kind: "search"; query: string }
	| { kind: "wait"; at: string }
	| { kind: "tasks" | "reminders" | "lists" | "related" };
export type DocumentRef = { key: string; version: number; parent?: string; space?: string };
export type Restore = { version: number; source: string };
export type Workflow = {
	verify?: Verification;
	replans?: number;
	restore?: Restore;
	notice?: import("./document-edit").Notice;
	round?: number;
	update?: DocumentRef;
	steps: Step[];
	results: string[];
};
export function workflow(raw: string): Workflow {
	return JSON.parse(raw);
}
export function stepLabel(step: Step, update?: DocumentRef) {
	switch (step.kind) {
		case "ask":
			return `相談：${step.question}（${step.choices.join(" / ")}）`;
		case "search":
			return `外部検索：${step.query}`;
		case "wait":
			return `${step.at.slice(0, 16).replace("T", " ")}（日本時間）まで待つ`;
		case "decide":
			return `${step.purpose}（必要なら${step.options.map((name) => labels[name]).join("・")}のうち1つを確認）`;
		case "tasks":
		case "reminders":
		case "lists":
			return `${labels[step.kind]}を確認`;
		case "related":
			return update ? "元の資料を確認" : "同じ話題の調査結果と比較";
	}
}
// A notice is staged before sending. Only a confirmed delivery sets checked.
export function progress(raw: string, checked: number | null) {
	const { steps, results, update, restore, verify, notice } = workflow(raw);
	if (restore) return { steps: [`第${restore.version}版の本文を復元`], done: 0 };
	return {
		...(checked !== null && notice && isVerificationStop(notice)
			? {
					incomplete: true,
					stopReason: verificationStops[notice],
				}
			: {}),
		steps: [
			...steps.map((s) => (s.kind === "search" ? "Web検索" : stepLabel(s, update))),
			verify ? verificationLabel(verify) : "結果をまとめて報告",
		],
		done: results.length,
	};
}
