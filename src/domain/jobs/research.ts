export const day = 86400000;
export type ResearchPlan = {
	query: string;
	extraQuery?: string | undefined;
	goal: string;
	at: string;
	days: number;
};
export type ResearchJob = {
	id: string;
	thread: string;
	goal: string;
	query: string;
	extra_query: string | null;
	due: number;
	remaining: number;
	status: "scheduled" | "running" | "completed" | "cancelled" | "failed";
	version: number;
	attempts: number;
	available: number;
	last: string;
	checked: number | null;
	pending: string | null;
};

export function validPlan(plan: ResearchPlan, now: number) {
	const time = Date.parse(plan.at);
	return (
		time > now &&
		time <= now + 365 * day &&
		new Date(time + 9 * 3600000).toISOString().slice(0, 16) === plan.at.slice(0, 16)
	);
}
export function describePlan(plan: ResearchPlan) {
	return `調査内容：${plan.goal}\n外部検索に送る語句：${plan.query}${plan.extraQuery ? `\n必要時の追加検索：${plan.extraQuery}` : ""}\n${plan.at.slice(0, 16).replace("T", " ")}（日本時間）から${plan.days === 1 ? "1回" : `毎日、計${plan.days}日間（条件に合う変化と最終結果を通知）`}`;
}
export function nextRun(job: ResearchJob, now: number) {
	const elapsed = Math.max(1, Math.floor((now - job.due) / day) + 1);
	return { due: job.due + elapsed * day, remaining: Math.max(0, job.remaining - elapsed) };
}
