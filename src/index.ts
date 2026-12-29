export { FamilyConversationAgent } from "./bootstrap/family-conversation-agent";
import { createApp } from "./bootstrap/create-app";
import type { Bindings } from "./bootstrap/create-app";
import { dispatchBackground } from "./bootstrap/dispatch-background";
import { dispatchReminders } from "./bootstrap/dispatch-reminders";
import { notifyImprovementPulls } from "./bootstrap/notify-improvement-pulls";
import { processGenerationBatch } from "./bootstrap/process-generation-batch";
import { runGarbageReminder } from "./bootstrap/run-garbage-reminder";

export default {
	async scheduled(controller, env) {
		const results = await Promise.allSettled([
			runGarbageReminder(controller.scheduledTime, env),
			dispatchReminders(controller.scheduledTime, env),
			dispatchBackground(controller.scheduledTime, env),
			notifyImprovementPulls(env),
		]);
		if (results.some((r) => r.status === "rejected")) throw new Error("Scheduled dispatch failed");
	},
	queue(batch, env) {
		return processGenerationBatch(batch, env);
	},
	fetch(request, env, context) {
		return createApp(env).fetch(request, env, context);
	},
} satisfies ExportedHandler<Bindings>;
