import type { ResearchJob } from "./research";
import { progress } from "./workflow";

export type RunEvent = { at: number; outcome: "reported" | "quiet" | "retry" | "failed" };
export function researchOverview(
	job: Pick<
		ResearchJob,
		"workflow" | "goal" | "status" | "available" | "remaining" | "last" | "checked"
	>,
	history: RunEvent[],
	document?: import("./workflow").DocumentRef & { markdown: string },
) {
	return {
		...(document ? { document } : {}),
		...(job.workflow ? { progress: progress(job.workflow, job.checked) } : {}),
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
