import { investigate } from "../application/jobs/research";
import { type ResearchJob, nextRun } from "../domain/jobs/research";
import { createLinePushSender } from "../infrastructure/line/push-sender";
import { diagnostics } from "../infrastructure/observability/diagnostics";
import { createTavilyWebSearch } from "../infrastructure/search/tavily-web-search";

import { type Runtime, advanceWorkflow } from "./workflow";
async function runStep(runtime: Runtime, job: ResearchJob) {
	if (job.pending !== null) return { summary: job.pending, notify: true };
	if (job.workflow) return advanceWorkflow(runtime, job, job.workflow);
	const key = runtime.env.TAVILY_API_KEY?.trim();
	if (!key || !runtime.reserve()) throw new Error("Research unavailable");
	const repo = runtime.store.threads.jobs;
	return investigate(job, createTavilyWebSearch(key), runtime.generator, Date.now(), {
		related: () => runtime.locked(async () => (repo.current(job) ? repo.related(job) : [])),
		reserveExtra: () => runtime.locked(async () => repo.current(job) && runtime.reserve()),
	});
}

async function deliver(runtime: Runtime, job: ResearchJob, summary: string) {
	const { store, env } = runtime;
	const group = env.LINE_ALLOWED_GROUP_ID?.trim();
	if (!group || !env.LINE_CHANNEL_ACCESS_TOKEN) throw new Error("Missing LINE configuration");
	const key = `research:${job.id}:${job.due}`;
	const text = `🔎 ${job.goal}\n${summary}`;
	let lineId: string | undefined;
	const sender = createLinePushSender(
		env.LINE_CHANNEL_ACCESS_TOKEN,
		fetch,
		diagnostics,
		async (id) => {
			lineId = id;
		},
	);
	await sender.push(group, text, key);
	await store.appendAssistant(key, text, Date.now(), lineId, job.thread);
}

export async function runResearch(runtime: Runtime, id: string, version: number) {
	const { locked, store } = runtime;
	const repo = store.threads.jobs;
	const job = await locked(async () => repo.claim(id, version, Date.now()));
	if (!job) return;
	try {
		const result = await runStep(runtime, job);
		if (!result) return;
		const { summary, notify } = result;
		await locked(async () => {
			if (notify || !nextRun(job, Date.now()).remaining) {
				if (!repo.stage(job, summary)) return;
				await deliver(runtime, job, summary);
			}
			repo.finish(job, summary, Date.now());
		});
	} catch {
		await locked(async () => repo.fail(job, Date.now()));
		diagnostics.failure("generation_job_failed");
	}
}
