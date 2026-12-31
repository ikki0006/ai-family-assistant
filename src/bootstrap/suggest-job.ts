import { suggestionPrompt } from "../application/prompts/workflow";
import { validPlan } from "../domain/jobs/research";
import { createGeminiToolAgent } from "../infrastructure/ai/gemini-text-generator";
import { lineCommands, lineWorkflowPlan } from "../presentation/tools/line-input";

import type { ConversationMessage } from "../application/conversation/conversation";
import { proposeResearch } from "../application/jobs/propose-research";
import type { Diagnostics } from "../application/ports/diagnostics";
import type { Topic } from "../application/proactive/suggest";
import type { SessionConversationStore } from "../infrastructure/memory/session-conversation-store";
import { diagnostics } from "../infrastructure/observability/diagnostics";
import type { Bindings } from "./create-app";

export async function suggestJob(env: Bindings, log: Diagnostics, messages: ConversationMessage[]) {
	const { AI, AI_GATEWAY_ID, TAVILY_API_KEY } = env;
	if (!AI || !AI_GATEWAY_ID) return;
	try {
		const run = createGeminiToolAgent(AI, AI_GATEWAY_ID, log, 20000);
		const history = messages
			.slice(-5)
			.map(({ role, text }) => ({ role, text: text.slice(0, 800) }));
		const result = await run(
			{
				system: suggestionPrompt,
				messages: [
					{ role: "user", content: JSON.stringify({ history, now: new Date().toISOString() }) },
				],
			},
			[],
			lineCommands(false).filter((t) => t.name === "plan_job"),
		);
		if ("text" in result || result.call.name !== "plan_job") return;
		const plan = lineWorkflowPlan(result.call.args);
		if ("update" in plan || "revise" in plan || !validPlan(plan, Date.now())) return;
		if (!TAVILY_API_KEY?.trim() && plan.steps.some((s) => s.kind === "search")) return;
		return plan;
	} catch {
		log.failure("conversation_tool_failed");
		return;
	}
}
export function canOffer(store: SessionConversationStore, topic: Topic, now: number) {
	const { source, thread, revisitAt } = topic;
	return (
		revisitAt !== null &&
		revisitAt <= now &&
		!topic.reminderAt &&
		!topic.revisionTitle &&
		!topic.preparation &&
		store.hasUserMessage(source) &&
		store.threads.anchor(source) === thread &&
		store.threads.jobs.canSuggest(thread, now) &&
		!store.threads.jobs.hasSource(source)
	);
}
export async function offerJob(store: SessionConversationStore, env: Bindings, topic: Topic) {
	if (!canOffer(store, topic, Date.now())) return;
	const { source, thread } = topic;
	const history = await store.threadHistory(thread, topic.at, 5);
	const original = history.find((m) => m.id === source);
	if (!original || original.speaker === "unknown" || original.role !== "user") return;
	const plan = await suggestJob(env, diagnostics, history.slice(0, history.indexOf(original) + 1));
	if (!plan?.steps) return;
	const menu = proposeResearch({ source, plan, proactive: true }, store.threads.jobs, {
		thread,
		latestText: original.text,
		now: Date.now(),
		quote: undefined,
		link: undefined,
		searchAvailable: !!env.TAVILY_API_KEY?.trim(),
	});
	if (menu.options) return { message: menu.text, options: menu.options };
}
