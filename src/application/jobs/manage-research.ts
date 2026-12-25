import { type RunEvent, researchOverview } from "../../domain/jobs/overview";
import type { ResearchJob, ResearchPlan } from "../../domain/jobs/research";
import type { ResearchCommand } from "../ports/research";
import type { ThreadRepository } from "../ports/thread-repository";

interface ResearchStore {
	list(thread?: string): ResearchJob[];
	history(id: string): RunEvent[];
	cancel(id: string, version: number): boolean;
	register(
		key: string,
		thread: string | undefined,
		plan: ResearchPlan,
		now: number,
	): { id: string; thread: string };
}

export function manageResearch(
	threads: ThreadRepository["threads"] & { jobs: ResearchStore },
	cmd: ResearchCommand,
	now: number,
) {
	const jobs = threads.jobs;
	const list = (thread?: string) =>
		jobs.list(thread).map((job) => ({
			id: job.id,
			thread: job.thread,
			version: job.version,
			...researchOverview(job, jobs.history(job.id)),
		}));
	switch (cmd.type) {
		case "list_threads":
			return threads
				.list(cmd.query, 20, cmd.offset)
				.map(({ id, title, status, last_message_at }) => ({ id, title, status, last_message_at }));
		case "get_thread": {
			const topic = threads.get(cmd.id);
			if (!topic) throw new Error("Unknown topic");
			return {
				id: topic.id,
				title: topic.title,
				summary: topic.summary,
				status: topic.status,
				jobs: list(cmd.id),
			};
		}
		case "list_agent_jobs":
			return list(cmd.thread);
		case "create_agent_job":
			return jobs.register(cmd.key, cmd.thread, cmd.plan, now);
		case "cancel_agent_job":
			if (!jobs.cancel(cmd.id, cmd.version)) throw new Error("Stale job");
			return { cancelled: true };
	}
}
