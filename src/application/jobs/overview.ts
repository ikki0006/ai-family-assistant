import type { ResearchJob } from "../../domain/jobs/research";

export type RunEvent = { at: number; outcome: "reported" | "quiet" | "retry" | "failed" };
export function researchOverview(job: ResearchJob, history: RunEvent[]) {
	return {
		goal: job.goal,
		status: job.status,
		next: job.status === "scheduled" ? job.available : null,
		remaining: job.status === "scheduled" || job.status === "running" ? job.remaining : 0,
		last: job.last,
		checked: job.checked,
		history: history.map(({ at, outcome }) => ({ at, outcome })),
	};
}
export type ResearchOverview = ReturnType<typeof researchOverview>;
