import { investigate } from "../application/jobs/research";
import { revisionApproval } from "../application/jobs/revisions";
import { type Notice, isVerificationStop, verificationStops } from "../domain/jobs/document-edit";
import { type ResearchJob, nextRun } from "../domain/jobs/research";
import { workflow } from "../domain/jobs/workflow";
import { createLinePushSender } from "../infrastructure/line/push-sender";
import { diagnostics } from "../infrastructure/observability/diagnostics";
import { createTavilyWebSearch } from "../infrastructure/search/tavily-web-search";

import { type Runtime, advanceWorkflow } from "./workflow";
async function runStep(runtime: Runtime, job: ResearchJob) {
	if (job.pending !== null) {
		const reason = job.workflow && workflow(job.workflow).notice;
		if (reason) return { kind: "notice" as const, reason };
		return { summary: job.pending, notify: true };
	}
	if (job.workflow) {
		const { restore, update } = workflow(job.workflow);
		if (restore && update) {
			const jobs = runtime.store.threads.jobs;
			const old = jobs.spaces.restore(update.key, restore.version);
			const row = jobs.reports.revision(update.key, restore.version);
			if (
				!jobs.documents.prior(job) ||
				!row ||
				!old ||
				old.identical ||
				old.source !== restore.source
			)
				throw Error("Stale restore");
			return { summary: row.markdown, notify: true };
		}
		return advanceWorkflow(runtime, job, job.workflow);
	}
	const key = runtime.env.TAVILY_API_KEY?.trim();
	if (!key || !runtime.reserve()) throw new Error("Research unavailable");
	const repo = runtime.store.threads.jobs;
	return investigate(job, createTavilyWebSearch(key), runtime.generator, Date.now(), {
		document: repo.watches.prior(job)?.markdown.slice(-8000),
		related: () => runtime.locked(async () => (repo.current(job) ? repo.related(job) : [])),
		reserveExtra: () => runtime.locked(async () => repo.current(job) && runtime.reserve()),
	});
}

function report(runtime: Runtime, job: ResearchJob, summary: string) {
	const jobs = runtime.store.threads.jobs;
	const doc = job.workflow ? jobs.documents.stage(job) : jobs.watches.stage(job);
	if (!doc) return summary;
	const { MCP_RESOURCE, WEB_ACCESS_AUD, WEB_ACCESS_TEAM, WEB_ACCESS_EMAILS } = runtime.env;
	if (
		!WEB_ACCESS_AUD ||
		!WEB_ACCESS_TEAM ||
		!WEB_ACCESS_EMAILS ||
		!MCP_RESOURCE?.startsWith("https://") ||
		!URL.canParse(MCP_RESOURCE)
	)
		return summary.length > 4500
			? `${summary.slice(0, 4499).replace(/[\uD800-\uDBFF]$/, "")}…`
			: summary;
	const url = new URL(MCP_RESOURCE);
	const excerpt = Array.from(summary).slice(0, 160).join("");
	return `${excerpt}${excerpt.length < summary.length ? "…" : ""}\n資料（第${doc.version}版）\n${url.origin}/app/?view=jobs#doc-${doc.key}`;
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

async function handleFailure(runtime: Runtime, job: ResearchJob) {
	const repo = runtime.store.threads.jobs;
	if (!repo.current(job)) return;
	const state = job.workflow ? workflow(job.workflow) : undefined;
	const ref = state?.update;
	const group = runtime.env.LINE_ALLOWED_GROUP_ID?.trim();
	const token = runtime.env.LINE_CHANNEL_ACCESS_TOKEN;
	const row = ref?.space ? repo.documents.search("", ref.key)[0] : undefined;
	if (
		!state ||
		state.restore ||
		!ref ||
		!row ||
		row.update.space !== ref.space ||
		row.update.parent === ref.parent ||
		!job.source ||
		!group ||
		!token
	)
		return repo.fail(job, Date.now());
	const menu = revisionApproval(
		{
			source: job.source,
			retry: { id: job.id, version: job.version + 1 },
			plan: {
				goal: job.goal,
				steps: state.steps.slice(0, state.steps.length - (state.replans ?? 0)),
				...(state.verify ? { verify: state.verify } : {}),
				query: "",
				days: 1,
				at: "now",
			},
		},
		row,
		true,
	);
	const buttons = runtime.replies.issue(menu.options, "family", Date.now());
	const key = `conflict:${job.id}:${job.version}`;
	try {
		await createLinePushSender(token, fetch, diagnostics).push(group, menu.text, key, buttons);
		runtime.replies.link(buttons, key);
		await runtime.store.appendAssistant(
			key,
			"資料の更新が競合したため、再確認をお願いしました。",
			Date.now(),
			undefined,
			job.thread,
		);
		repo.fail({ ...job, attempts: 3 }, Date.now());
	} catch {
		repo.fail(job, Date.now());
	}
}
const notices: Record<Notice, string> = {
	...verificationStops,
	unchanged: "本文に変更がないため、新しい版は作りませんでした。",
	ambiguous:
		"変更する箇所を特定できなかったため、資料はそのままです。見出しや変更前の一文を添えて、もう一度依頼してください。",
	limit: "一度に扱える長さを超えたため、資料は保存していません。内容を分けて依頼してください。",
	invalid: "結果を安全に反映できなかったため、資料は保存していません。もう一度依頼してください。",
};
async function sendNotice(runtime: Runtime, job: ResearchJob, reason: Notice) {
	const repo = runtime.store.threads.jobs;
	if (!repo.current(job)) return;
	repo.documents.prior(job);
	const text =
		job.pending ??
		(isVerificationStop(reason) ? `${notices[reason]}資料は保存していません。` : notices[reason]);
	if (!repo.stageNotice(job, reason, text)) return;
	await deliver(runtime, job, text);
	repo.finishNotice(job, reason, text, Date.now());
}
export async function runResearch(runtime: Runtime, id: string, version: number) {
	const { locked, store } = runtime;
	const repo = store.threads.jobs;
	const job = await locked(async () => repo.claim(id, version, Date.now()));
	if (!job) return;
	try {
		const result = await runStep(runtime, job);
		if (!result) return;
		if ("reason" in result) return await locked(() => sendNotice(runtime, job, result.reason));
		const { summary, notify } = result;
		await locked(async () => {
			if (notify || (!repo.watches.get(job.id) && !nextRun(job, Date.now()).remaining)) {
				if (!repo.stage(job, summary)) return;
				await deliver(runtime, job, report(runtime, job, summary));
			}
			repo.finish(job, summary, Date.now());
		});
	} catch {
		await locked(() => handleFailure(runtime, job));
		diagnostics.failure("generation_job_failed");
	}
}
