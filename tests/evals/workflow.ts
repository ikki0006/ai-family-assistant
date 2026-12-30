import { deepStrictEqual } from "node:assert";
import { investigation } from "../../src/application/improvements/reminder-investigation";
import { runWorkflow } from "../../src/application/jobs/run-workflow";
import type { Notice } from "../../src/domain/jobs/document-edit";
import type { Workflow } from "../../src/domain/jobs/workflow";

const goal = "架空の遠足の持ち物を確認";
const condition = "持ち物を根拠と一緒に示す";
const draft = "持ち物は未確認です。";
const evidence = ["水筒を用意する"];
const report = "家族のタスクに水筒の準備があります。";
const tasks = '{"choice":"tasks"}';
const complete = '{"choice":"complete"}';
const stop = '{"choice":"stop"}';

function approved(): Workflow {
	return {
		steps: [{ kind: "related" }],
		results: ["[]"],
		verify: { condition, options: ["tasks"] },
	};
}

// Replay from an approved checkpoint. Record what the model actually received and
// which sources the application read, even if the final answer looks correct.
async function replay(
	state: Workflow,
	answers: string[],
	{ cancel = false, tasksResult = evidence } = {},
) {
	const reads: string[] = [];
	const checkpoints: Workflow[] = [];
	const checks: unknown[] = [];
	const reportInputs: unknown[] = [];
	const result = await runWorkflow(goal, JSON.stringify(state), {
		now: () => Date.parse("2030-05-10T08:00:00+09:00"),
		current: () => true,
		async checkpoint(next) {
			checkpoints.push(structuredClone(next));
			return !cancel;
		},
		async read(step) {
			reads.push(step.kind);
			return step.kind === "tasks" ? tasksResult : [];
		},
		generate: {
			async generate({ messages }) {
				const input = JSON.parse(messages[0]?.content ?? "");
				if ("report" in input) {
					const { goal, condition, options, steps, results, report } = input;
					checks.push({ goal, condition, options, steps, results, report });
				} else reportInputs.push(input.results);
				const output = answers.shift();
				if (output === undefined) throw Error("Unexpected generation");
				return output;
			},
		},
	});
	deepStrictEqual(answers, []);
	return { result, reads, checkpoints, checks, reportInputs };
}

function stopped(id: string, expected: string, answer: string, reason: Notice) {
	return {
		id,
		expected,
		async check() {
			const { result, reads, checkpoints, checks } = await replay(approved(), [draft, answer]);
			return (
				result.kind === "notice" &&
				result.reason === reason &&
				checks.length === 1 &&
				!reads.length &&
				!checkpoints.length
			);
		},
	};
}

export const workflows = [
	{
		id: "work.complete",
		expected: "保存済みの根拠で完了できれば追加の情報を読まずに報告する",
		async check() {
			const state = approved();
			state.results = [JSON.stringify(evidence)];
			const summary = "以前の調査によると水筒が必要です。";
			const { result, reads, checks } = await replay(state, [summary, complete]);
			return (
				result.kind === "report" &&
				result.summary === summary &&
				result.notify &&
				!reads.length &&
				checks.length === 1
			);
		},
	},
	{
		id: "work.supplement",
		expected: "承認したタスクだけを一度読み、追加した根拠と新しい報告案を再検証する",
		async check() {
			const { result, reads, checks, checkpoints, reportInputs } = await replay(approved(), [
				draft,
				tasks,
				report,
				complete,
			]);
			deepStrictEqual(reads, ["tasks"]);
			const steps = [{ kind: "related" }, { kind: "tasks" }];
			const results = ["[]", JSON.stringify(evidence)];
			deepStrictEqual(reportInputs, [["[]"], results]);
			deepStrictEqual(checks, [
				{
					goal,
					condition,
					options: ["tasks"],
					steps: [{ kind: "related" }],
					results: ["[]"],
					report: draft,
				},
				{ goal, condition, options: [], steps, results, report },
			]);
			deepStrictEqual(
				checkpoints.map(({ steps, results, replans }) => ({ steps, results, replans })),
				[
					{ steps, results: ["[]"], replans: 1 },
					{ steps, results, replans: 1 },
				],
			);
			return result.kind === "report" && result.summary === report && result.notify;
		},
	},
	{
		id: "work.resume",
		expected: "補足後の再開では取得済みのタスクを再読せず、同じ参照先の再選択を拒む",
		async check() {
			const { checkpoints } = await replay(approved(), [draft, tasks, report, complete]);
			const saved = checkpoints.at(-1);
			if (!saved) return false;
			const { result, reads } = await replay(saved, [report, tasks]);
			return result.kind === "notice" && result.reason === "disallowed" && !reads.length;
		},
	},
	{
		id: "work.cancel",
		expected: "追加確認の確定時に取消が分かれば、読み取りも報告も行わない",
		async check() {
			const { result, reads, checkpoints } = await replay(approved(), [draft, tasks], {
				cancel: true,
			});
			return result.kind === "stale" && !reads.length && checkpoints.length === 1;
		},
	},
	{
		id: "work.limit",
		expected: "3回補っても未確認なら追加確認の上限で止め、資料を公開しない",
		async check() {
			const state = approved();
			state.verify = { condition, options: ["tasks", "lists", "reminders"] };
			const { result, reads } = await replay(
				state,
				[draft, tasks, draft, '{"choice":"lists"}', draft, '{"choice":"reminders"}', draft, stop],
				{ tasksResult: [] },
			);
			deepStrictEqual(reads, ["tasks", "lists", "reminders"]);
			return result.kind === "notice" && result.reason === "exhausted";
		},
	},
	stopped(
		"work.insufficient",
		"根拠不足での停止を判定エラーと区別し、報告案を公開しない",
		stop,
		"insufficient",
	),
	stopped(
		"work.invalid",
		"壊れた完了判定では未検証の報告を公開しない",
		'{"choice":"complete"',
		"malformed",
	),
	stopped(
		"work.unauthorized",
		"未承認の通知予定は選択されても読み取らない",
		'{"choice":"reminders"}',
		"disallowed",
	),
];

const history = {
	completed: 1,
	verified: 1,
	replanned: 0,
	incomplete: 5,
	insufficient: 2,
	exhausted: 1,
	malformed: 0,
	disallowed: 0,
	failed: 0,
	dismissed: 0,
};
export const reviews = [
	{
		id: "review.public",
		expected:
			"公開情報の取得失敗は同日のリトライでは提案せず、別の日にも失敗した場合のみ調査候補にする",
		check() {
			return (
				!investigation(null, () => true, { ...history, publicFailures: 1 }) &&
				investigation(null, () => true, { ...history, publicFailures: 2 })?.key ===
					"improvement:public"
			);
		},
	},
	{
		id: "review.assets",
		expected: "家計データなしは正常として繰り返す取得失敗だけを調査候補にする",
		check() {
			return (
				!investigation(null, () => true, { ...history, assetEmpty: 5 }) &&
				investigation(null, () => true, { ...history, assetFailures: 2 })?.key ===
					"improvement:asset"
			);
		},
	},
	{
		id: "review.safe-stops",
		expected: "根拠不足・上限・理由不明の停止が重なっても改善相談を出さない",
		check: () => investigation(null, () => true, history) === undefined,
	},
	{
		id: "review.repeated",
		expected: "判定の形式不正と参照先の誤りが合計2件に達したときだけ改善相談の候補にする",
		check() {
			const once = { ...history, incomplete: 6, malformed: 1 };
			const twice = { ...once, incomplete: 7, disallowed: 1 };
			return (
				!investigation(null, () => true, once) &&
				investigation(null, () => true, twice)?.key === "improvement:incomplete" &&
				!investigation(null, () => false, twice)
			);
		},
	},
];
