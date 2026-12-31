import type { Diagnostics } from "../../application/ports/diagnostics";
import { type Area, type ObservedTools, toolArea } from "../../domain/proactive/turn-review";

import { TurnUsage } from "../ai/turn-usage";

export const diagnostics: Diagnostics = {
	groupSetup(groupId) {
		if (!/^C[0-9a-f]{32}$/.test(groupId)) return;
		console.info(JSON.stringify({ event: "group_setup_required", groupId }));
	},
	failure(code, upstreamStatus, issues) {
		// Only fixed codes, configuration issue names, and HTTP status numbers; never pass requests or Error objects.
		console.error(JSON.stringify({ event: code, upstreamStatus, issues }));
	},
};

// One random reference per turn. Never correlate with a LINE user, event, or thread ID.
export function conversationLog(receivedAt?: number) {
	const reference = crypto.randomUUID().slice(0, 8);
	const started = Date.now();
	const log: Diagnostics = {
		groupSetup: diagnostics.groupSetup,
		failure(code, upstreamStatus, issues) {
			console.error(
				JSON.stringify({
					event: code,
					reference,
					elapsedMs: Date.now() - started,
					upstreamStatus,
					issues,
				}),
			);
		},
	};
	function routing(
		mode: "observe" | "respond" | "suggest" | "read",
		candidates: number,
		matched: boolean,
		anchored: boolean,
		continuation = false,
	) {
		console.info(
			JSON.stringify({
				event: "thread_routing",
				reference,
				mode,
				candidates,
				matched,
				anchored,
				continuation,
			}),
		);
	}
	function context(rounds: number, matched: boolean) {
		console.info(JSON.stringify({ event: "context_lookup", reference, rounds, matched }));
	}
	const observed: ObservedTools = {};
	function tool(name: string, offeredOnly = false) {
		const area = toolArea(name);
		if (area) observed[area] = offeredOnly ? (observed[area] ?? 0) : 1;
	}
	return {
		...log,
		reference,
		routing,
		context,
		usage: new TurnUsage(receivedAt === undefined ? 0 : receivedAt + 45000),
		tool,
		unavailable: (area: Area) => {
			delete observed[area];
		},
		observations: (generated: boolean) => (generated ? observed : null),
	};
}
export type ConversationLog = ReturnType<typeof conversationLog>;
