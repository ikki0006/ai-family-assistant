import type { Diagnostics } from "../../application/ports/diagnostics";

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
export function conversationLog() {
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
		mode: "observe" | "respond" | "suggest" | "read" | "confirm",
		candidates: number,
		matched: boolean,
		anchored: boolean,
	) {
		console.info(
			JSON.stringify({ event: "thread_routing", reference, mode, candidates, matched, anchored }),
		);
	}
	return { ...log, reference, routing };
}
export type ConversationLog = ReturnType<typeof conversationLog>;
