import { checkCollection } from "./collection-check";
import type { Bindings } from "./create-app";
export async function dispatchBackground(now: number, env: Bindings) {
	const group = env.LINE_ALLOWED_GROUP_ID?.trim();
	if (!group || !env.CONVERSATIONS || !env.JOBS_QUEUE || !env.DB) return;
	const agent = env.CONVERSATIONS.get(env.CONVERSATIONS.idFromName(group));
	const results = await Promise.allSettled([
		agent.scheduleMemory(now),
		agent.scheduleResearch?.(now),
		agent.scheduleBriefings?.(now),
		checkCollection(env, group, now, "schedule"),
	]);
	const failure = results.find((r) => r.status === "rejected");
	if (failure) throw failure.reason;
}
