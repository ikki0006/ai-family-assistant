export type Step =
	| { kind: "ask"; question: string; choices: string[] }
	| { kind: "search"; query: string }
	| { kind: "wait"; at: string }
	| { kind: "tasks" | "reminders" | "lists" | "related" };
export type DocumentRef = { key: string; version: number; parent?: string; space?: string };
export type Restore = { version: number; source: string };
export type Workflow = {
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
		case "tasks":
			return "家族のタスクを確認";
		case "reminders":
			return "家族の通知予定を確認";
		case "lists":
			return "共有リストを確認";
		case "related":
			return update ? "元の資料を確認" : "同じ話題の調査結果と比較";
	}
}
export function progress(raw: string) {
	const { steps, results, update, restore } = workflow(raw);
	if (restore) return { steps: [`第${restore.version}版の本文を復元`], done: 0 };
	return {
		steps: [
			...steps.map((s) => (s.kind === "search" ? "Web検索" : stepLabel(s, update))),
			"結果をまとめて報告",
		],
		done: results.length,
	};
}
