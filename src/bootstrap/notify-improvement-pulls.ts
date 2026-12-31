import {
	failedImprovementRun,
	findImprovementPull,
} from "../infrastructure/github/improvement-pull";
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
	for (const { id, version, summary, age } of checks) {
		try {
			const pull = await findImprovementPull(id, version, fetcher);
			const failed =
				!pull && age >= 240 ? await failedImprovementRun(id, version, fetcher) : undefined;
			if (!pull && !failed) continue;
			const subject = summary.split(/\r?\n/, 1)[0]?.trim();
			const text = [
				pull
					? `改善PR #${pull.number} ができました。`
					: "改善の実行が正常に終了しませんでした。自動で再実行はしません。",
				subject,
				pull?.url ?? failed,
			]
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
