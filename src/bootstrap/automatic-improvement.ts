import { dispatchClaimed } from "../application/improvements/handle-improvement";
import { automaticSpecification } from "../application/improvements/investigation";
import { createImprovementDispatcher } from "../infrastructure/github/improvement-dispatcher";
import type { TurnReviews } from "../infrastructure/memory/turn-reviews";
import { diagnostics } from "../infrastructure/observability/diagnostics";
import {
	createImprovementRepository,
	recentAutomaticIssues,
	reserveAutomaticImprovement,
} from "../infrastructure/persistence/d1/improvement-repository";
import type { Bindings } from "./create-app";

export async function scheduleImprovement(
	env: Bindings,
	reviews: Pick<TurnReviews, "repeatedIssues">,
	now: number,
	fetcher: typeof fetch = fetch,
) {
	const group = env.LINE_ALLOWED_GROUP_ID?.trim();
	const token = env.GH_IMPROVEMENT_TOKEN?.trim();
	const release = env.CF_VERSION_METADATA?.id;
	const db = env.DB;
	if (!db || !group || !token || !release || new Date(now).getUTCMinutes() !== 0) return;
	if (!/^C[0-9a-f]{32}$/.test(group)) return;
	try {
		const issues = reviews.repeatedIssues(now, release);
		if (!issues.length) return;
		const recent = await recentAutomaticIssues(db, group, release);
		for (const issue of issues) {
			if (recent.has(issue)) continue;
			const specification = automaticSpecification(issue);
			if (!specification) continue;
			const request = await reserveAutomaticImprovement(db, group, release, issue, specification);
			if (!request) return;
			const sent = await dispatchClaimed(request, {
				repository: createImprovementRepository(db),
				dispatcher: createImprovementDispatcher(token, fetcher),
			});
			if (!sent) diagnostics.failure("improvement_dispatch_failed");
			return;
		}
	} catch {
		diagnostics.failure("improvement_dispatch_failed");
	}
}
