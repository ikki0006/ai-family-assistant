import { createRespondToMention } from "../application/conversation/respond-to-mention";
import { type GenerationJob, generationInWindow } from "../application/ports/generation-queue";
import { createGeminiTextGenerator } from "../infrastructure/ai/gemini-text-generator";
import { createLineAnswerSender } from "../infrastructure/line/answer-sender";
import { diagnostics } from "../infrastructure/observability/diagnostics";
import { createGenerationClaims } from "../infrastructure/persistence/d1/generation-claims";
import { parseGenerationJob } from "../presentation/queue/generation-job";
import { parseReminderJob } from "../presentation/queue/reminder-job";
import { checkCollection } from "./collection-check";
import type { Bindings } from "./create-app";
import { refreshWeather } from "./weather";

function conversation(env: Bindings, group: string) {
	if (!env.CONVERSATIONS) throw new Error("Missing conversations binding");
	return env.CONVERSATIONS.get(env.CONVERSATIONS.idFromName(group));
}

async function processMemory(body: Record<string, unknown>, env: Bindings) {
	if (typeof body.groupId !== "string" || typeof body.token !== "string" || body.token.length > 100)
		return;
	if (body.groupId !== env.LINE_ALLOWED_GROUP_ID?.trim()) return;
	await conversation(env, body.groupId).organize(body.token);
}

async function processResearch(body: Record<string, unknown>, env: Bindings) {
	if (
		typeof body.groupId !== "string" ||
		!body.groupId ||
		body.groupId !== env.LINE_ALLOWED_GROUP_ID?.trim() ||
		typeof body.id !== "string" ||
		typeof body.version !== "number"
	)
		return true;
	await conversation(env, body.groupId).runResearch?.(body.id, body.version);
	return true;
}
async function processTypedJob(body: unknown, env: Bindings): Promise<boolean> {
	if (typeof body !== "object" || body === null || !("type" in body)) return false;
	switch (body.type) {
		case "weather-check":
		case "collection-check":
		case "briefing":
			await processTimedJob(body, env);
			return true;
		case "research":
			return processResearch(body, env);
		case "memory":
			await processMemory(body, env);
			return true;
		case "reminder": {
			const job = parseReminderJob(body);
			if (job.groupId === env.LINE_ALLOWED_GROUP_ID?.trim())
				await conversation(env, job.groupId).deliver(job);
			return true;
		}
		case "tasks": {
			const group = "groupId" in body ? body.groupId : undefined;
			if (typeof group === "string" && group === env.LINE_ALLOWED_GROUP_ID?.trim())
				await conversation(env, group).deliverTasks();
			return true;
		}
		default:
			return false;
	}
}

// Get a fresh RPC stub after a transport error. The DO also gates both calls with
// the same atomic D1 insert, even if the first call is still running.
async function dispatchText(env: Bindings, job: GenerationJob, db: D1Database) {
	try {
		await conversation(env, job.groupId).answerQueuedText(job);
	} catch (error) {
		if (await createGenerationClaims(db).has(job.eventId)) {
			diagnostics.failure("generation_after_claim_failed");
			throw error;
		}
		if (!generationInWindow(job.receivedAt, Date.now())) return;
		diagnostics.failure("generation_before_claim_retry");
		await conversation(env, job.groupId).answerQueuedText(job);
	}
}

async function processGeneration(body: unknown, env: Bindings, fetcher: typeof fetch) {
	const job = parseGenerationJob(body);
	if (job.threadScan && (!env.CONVERSATIONS || !job.passive)) return;
	const now = Date.now();
	if (job.groupId !== env.LINE_ALLOWED_GROUP_ID?.trim() || !generationInWindow(job.receivedAt, now))
		return;
	const gatewayId = env.AI_GATEWAY_ID?.trim();
	const token = env.LINE_CHANNEL_ACCESS_TOKEN?.trim();
	if (!env.AI || !gatewayId || !token || !env.DB)
		throw new Error("Missing generation configuration");
	const attachment = job.imageId ?? job.attachment;
	if (env.CONVERSATIONS && job.memory && !attachment) return dispatchText(env, job, env.DB);
	if (!(await createGenerationClaims(env.DB).claim(job.eventId, now))) return;
	if (env.CONVERSATIONS) {
		if (attachment) await conversation(env, job.groupId).answer(job);
		return;
	}
	if (attachment) throw new Error("Missing conversations binding for image");
	const respond = createRespondToMention(
		createLineAnswerSender(token, job, fetcher, diagnostics),
		job.groupId,
		createGeminiTextGenerator(env.AI, gatewayId, diagnostics),
		diagnostics,
	);
	await respond({ ...job, chatType: "group", mentioned: true });
}

export async function processGenerationBatch(
	batch: MessageBatch<unknown>,
	env: Bindings,
	fetcher: typeof fetch = fetch,
) {
	for (const message of batch.messages) {
		try {
			if (!(await processTypedJob(message.body, env)))
				await processGeneration(message.body, env, fetcher);
			message.ack();
		} catch {
			// Do not log the queued message or exception, both may contain personal data.
			diagnostics.failure("generation_job_failed");
			message.retry();
		}
	}
}

async function processTimedJob(body: Record<string, unknown>, env: Bindings) {
	const { groupId, tick } = body;
	if (
		typeof groupId !== "string" ||
		!groupId ||
		groupId !== env.LINE_ALLOWED_GROUP_ID?.trim() ||
		typeof tick !== "number" ||
		!Number.isSafeInteger(tick)
	)
		return;
	if (body.type === "collection-check") await checkCollection(env, groupId, tick, "run");
	else if (body.type === "weather-check") {
		await refreshWeather(env, groupId, tick);
		if (body.resume === true) await conversation(env, groupId).runBriefings?.(tick);
	} else await conversation(env, groupId).runBriefings?.(tick);
}
