import { type Step, type Verification, stepLabel, verificationLabel } from "./workflow";
export const day = 86400000;
export type ResearchPlan = {
	steps?: Step[];
	verify?: Verification;
	revise?: string;
	restore?: import("./workflow").Restore;
	space?: string | undefined;
	once?: boolean | undefined;
	update?: import("./workflow").DocumentRef;
	query: string;
	extraQuery?: string | undefined;
	goal: string;
	at: string;
	days: number;
};
export type ResearchJob = {
	source?: string | null;
	id: string;
	thread: string;
	goal: string;
	query: string;
	extra_query: string | null;
	due: number;
	remaining: number;
	status: "scheduled" | "running" | "waiting" | "completed" | "cancelled" | "failed";
	version: number;
	attempts: number;
	available: number;
	last: string;
	checked: number | null;
	pending: string | null;
	workflow: string | null;
};

function validChoices(steps: Step[], check?: Verification) {
	const count = steps.filter((s) => s.kind === "decide").length;
	if (!check) return count <= 1 && steps[0]?.kind !== "decide";
	const { options } = check;
	return (
		!count &&
		steps.length + options.length <= 6 &&
		new Set(options).size === options.length &&
		!options.some((name) => steps.some((s) => s.kind === name))
	);
}
export function validPlan(plan: ResearchPlan, now: number) {
	if (plan.steps) {
		if (!validChoices(plan.steps, plan.verify)) return false;
		let previous = now;
		for (const step of plan.steps) {
			if (step.kind !== "wait") continue;
			if (
				!validPlan({ query: "", goal: "", at: step.at, days: 1 }, now) ||
				Date.parse(step.at) <= previous
			)
				return false;
			previous = Date.parse(step.at);
		}
		return plan.steps.length > 0 && plan.steps.length <= 6;
	}
	if (plan.verify) return false;
	const time = Date.parse(plan.at);
	return (
		time > now &&
		time <= now + 365 * day &&
		new Date(time + 9 * 3600000).toISOString().slice(0, 16) === plan.at.slice(0, 16)
	);
}
export function describePlan(plan: ResearchPlan) {
	if (plan.steps)
		return [
			plan.goal,
			...plan.steps.map((s, i) => `${i + 1}. ${stepLabel(s, plan.update)}`),
			...(plan.verify ? [verificationLabel(plan.verify)] : []),
			"結果をまとめて家族に報告します。",
		].join("\n");
	return `調査内容：${plan.goal}\n外部検索に送る語句：${plan.query}${plan.extraQuery ? `\n必要時の追加検索：${plan.extraQuery}` : ""}\n${plan.at.slice(0, 16).replace("T", " ")}（日本時間）から${plan.days === 1 ? "1回" : `毎日、計${plan.days}日間（${plan.update ? "条件に合う変化のみ通知" : "条件に合う変化と最終結果を通知"}）`}`;
}
export function nextRun(job: ResearchJob, now: number) {
	const elapsed = Math.max(1, Math.floor((now - job.due) / day) + 1);
	return { due: job.due + elapsed * day, remaining: Math.max(0, job.remaining - elapsed) };
}

export function publicStatus(
	status: ResearchJob["status"] | "planned" | "working",
): ResearchJob["status"] {
	return status === "planned" ? "scheduled" : status === "working" ? "running" : status;
}
