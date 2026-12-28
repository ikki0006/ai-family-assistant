import { runWorkflow } from "../application/jobs/run-workflow";
import type { TextGenerator } from "../application/ports/text-generator";
import { listFamilyReminders } from "../application/reminders/list-family-reminders";
import { familyLists, familyTasks } from "../application/schedules/family-overview";
import type { ResearchJob } from "../domain/jobs/research";
import { day } from "../domain/jobs/research";
import { type Step, workflow } from "../domain/jobs/workflow";
import { createLinePushSender } from "../infrastructure/line/push-sender";
import type { SessionConversationStore } from "../infrastructure/memory/session-conversation-store";
import { diagnostics } from "../infrastructure/observability/diagnostics";
import { createFamilyLists } from "../infrastructure/persistence/d1/family-lists";
import { createFamilyTasks } from "../infrastructure/persistence/d1/family-tasks";
import { createReminderRepository } from "../infrastructure/persistence/d1/reminders";
import { createTavilyWebSearch } from "../infrastructure/search/tavily-web-search";
import type { Bindings } from "./create-app";
export interface Runtime {
	replies: import("../infrastructure/memory/quick-replies").QuickReplies;
	env: Bindings;
	store: SessionConversationStore;
	locked: <T>(fn: () => Promise<T>) => Promise<T>;
	reserve: () => boolean;
	generator: (tools: import("../application/ports/read-tools").ReadTool[]) => TextGenerator;
}

function questionKey(id: string, index: number, round?: number) {
	return round === undefined ? `ask:${id}:${index}` : `ask:${id}:${index}:${round}`;
}
async function ask(
	rt: Runtime,
	job: ResearchJob,
	step: Extract<Step, { kind: "ask" }>,
	index: number,
) {
	const group = rt.env.LINE_ALLOWED_GROUP_ID?.trim();
	if (!group || !rt.env.LINE_CHANNEL_ACCESS_TOKEN) throw Error("Missing LINE");
	const round = job.workflow ? workflow(job.workflow).round : undefined;
	const key = questionKey(job.id, index, round);
	const text = `${job.goal}\n${step.question}`;
	const buttons = rt.replies.issue(
		step.choices.map((label, choice) => ({
			label,
			choice: { kind: "job_answer", round, id: job.id, index, choice },
		})),
		"family",
		Date.now(),
		7 * day,
	);
	let lineId: string | undefined;
	await createLinePushSender(rt.env.LINE_CHANNEL_ACCESS_TOKEN, fetch, diagnostics, async (id) => {
		lineId = id;
	}).push(group, text, key, buttons);
	rt.replies.link(buttons, key);
	await rt.store.appendAssistant(key, text, Date.now(), lineId, job.thread);
	rt.store.threads.jobs.pause(job, Date.now() + 7 * day, true);
}

export async function advanceWorkflow(rt: Runtime, job: ResearchJob, raw: string) {
	const jobs = rt.store.threads.jobs;
	const group = rt.env.LINE_ALLOWED_GROUP_ID?.trim();
	const db = rt.env.DB;
	if (!group || !db) throw Error("Missing family");
	const action = await runWorkflow(job.goal, raw, {
		prior: jobs.documents.prior(job)?.markdown,
		now: Date.now,
		generate: rt.generator([]),
		current: () => jobs.current(job),
		checkpoint: (state) => rt.locked(async () => jobs.checkpoint(job, state, Date.now())),
		read: async (step) => {
			if (!jobs.current(job)) throw Error("Stopped");
			switch (step.kind) {
				case "tasks":
					return familyTasks(createFamilyTasks(db), group, Date.now());
				case "lists":
					return familyLists(createFamilyLists(db), group);
				case "reminders":
					return (await listFamilyReminders(createReminderRepository(db), group)).filter(
						(item) => item.status === "active",
					);
				case "related":
					return workflow(raw).update ? [] : jobs.related(job);
				case "search": {
					const key = rt.env.TAVILY_API_KEY?.trim();
					if (!key || !rt.reserve()) throw Error("No search");
					return createTavilyWebSearch(key).search(step.query);
				}
			}
		},
	});
	if (action.kind === "report" || action.kind === "notice") return action;
	await rt.locked(async () => {
		if (!jobs.current(job)) return;
		if (action.kind === "ask") await ask(rt, job, action.step, action.index);
		if (action.kind === "wait") jobs.pause(job, action.until, false);
	});
}

export function pendingChoices(jobs: ResearchJob[], replies: Runtime["replies"], now: number) {
	const pending = jobs.filter((j) => j.status === "waiting" && j.available > now && j.workflow);
	const target = pending.at(-1);
	if (!target?.workflow) return { text: "回答待ちの仕事はありません。", buttons: [] };
	const state = workflow(target.workflow);
	const index = state.results.length;
	const step = state.steps[index];
	if (step?.kind !== "ask") throw Error("Missing question");
	const result = {
		text: `回答待ち ${pending.length}件\n${target.goal}\n${step.question}`,
		buttons: replies.issue(
			step.choices.map((label, choice) => ({
				label,
				choice: { kind: "job_answer", round: state.round, id: target.id, index, choice },
			})),
			"family",
			now,
			target.available - now,
		),
	};
	replies.link(result.buttons, questionKey(target.id, index, state.round));
	return result;
}
