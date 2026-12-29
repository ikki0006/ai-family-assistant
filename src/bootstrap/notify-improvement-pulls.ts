import { findImprovementPull } from "../infrastructure/github/improvement-pull";
import { createLinePushSender } from "../infrastructure/line/push-sender";
import { diagnostics } from "../infrastructure/observability/diagnostics";
import {
	completeImprovementNotice,
	reserveImprovementChecks,
} from "../infrastructure/persistence/d1/improvement-repository";
import type { Bindings } from "./create-app";

export async function notifyImprovementPulls(env: Bindings, fetcher: typeof fetch = fetch) {
	const group = env.LINE_ALLOWED_GROUP_ID?.trim();
	const token = env.LINE_CHANNEL_ACCESS_TOKEN?.trim();
	const db = env.DB;
	if (!db || !group || !/^C[0-9a-f]{32}$/.test(group) || !token) return;
	const checks = await reserveImprovementChecks(db, group);
	const sender = createLinePushSender(token, fetcher, diagnostics, async (id, text) => {
		const conversations = env.CONVERSATIONS;
		if (conversations)
			await conversations.get(conversations.idFromName(group)).recordSent(id, text);
	});
	for (const { id, version, summary } of checks) {
		try {
			const pull = await findImprovementPull(id, version, fetcher);
			if (!pull) continue;
			const subject = summary.split(/\r?\n/, 1)[0]?.trim();
			const text = [`改善PR #${pull.number} ができました。`, subject, pull.url]
				.filter(Boolean)
				.join("\n");
			await sender.push(group, text, `improvement:${id}:v${version}`);
			await completeImprovementNotice(db, group, id, version);
		} catch {
			// Retry with the same LINE retry key on a later tick, never redispatch Actions.
			diagnostics.failure("improvement_notification_failed");
		}
	}
}
