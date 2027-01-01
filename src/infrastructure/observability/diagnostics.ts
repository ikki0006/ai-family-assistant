import type { Diagnostics, LookupResolution, ReadStage } from "../../application/ports/diagnostics";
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
	let stage = "会話の読み込み";
	let detail = "";
	let sending = false;
	const log: Diagnostics = {
		groupSetup: diagnostics.groupSetup,
		failure(code, upstreamStatus, issues) {
			if (code.startsWith("llm_") || code === "conversation_tool_invalid") trace.cause ??= code;
			if (upstreamStatus) detail = `HTTP ${upstreamStatus}`;
			if (code === "llm_timeout") detail = "タイムアウト";
			if (code === "llm_invalid_response") detail = "応答形式エラー";
			if (code === "conversation_tool_read_failed") detail = "データ取得エラー";
			console.error(
				JSON.stringify({
					event: code,
					stage,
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
	const trace = {
		route: undefined as "unavailable" | "observe" | "read" | "respond" | "suggest" | undefined,
		recipient: undefined as "direct" | "continuation" | "passive" | undefined,
		reference: false,
		mismatch: undefined as true | undefined,
		result: undefined as "incomplete" | "mismatch" | "verified" | undefined,
		delivery: "none" as "none" | "unknown" | "accepted",
		operation: undefined as "attempt" | "failed" | "returned" | undefined,
		cause: undefined as string | undefined,
		failure: undefined as "routing" | "read" | "answer" | "operation" | "delivery" | undefined,
		ungrounded: undefined as true | undefined,
		topic: "new" as "new" | "matched" | "quoted",
		purpose: "conversation",
		web: undefined as "offered" | "absent" | undefined,
		lookup: undefined as LookupResolution | undefined,
		miss: undefined as number | undefined,
		selection: undefined as { requested: number; selected: number } | undefined,
		stop: "pending" as
			| "pending"
			| "observe"
			| "plain"
			| "direct"
			| "search"
			| "operation"
			| "clarify"
			| "failure",
		reads: {} as Partial<Record<Area, ReadStage[]>>,
	};
	function evidence(name: string, stage: ReadStage) {
		const area = toolArea(name);
		if (!area) return;
		if (stage === "failed") trace.failure ??= "read";
		const stages = trace.reads[area] ?? [];
		trace.reads[area] = stages;
		if (!stages.includes(stage)) stages.push(stage);
	}
	function tool(name: string, offeredOnly = false) {
		const area = toolArea(name);
		if (area) observed[area] = offeredOnly ? (observed[area] ?? 0) : 1;
	}
	return {
		...log,
		reference,
		at(
			label:
				| "Decisions・宛先と意図の判定"
				| "Decisions・話題の再判定"
				| "履歴の検索語生成"
				| "履歴の検索"
				| "自動判定の回数制限"
				| "AI接続設定"
				| "回答の準備"
				| "操作の実行"
				| "情報の照会"
				| "画像の確認",
		) {
			stage = label;
			detail = "";
		},
		notice(message = "少し待ってから、私をメンションしてもう一度お試しください。", label = stage) {
			const guidance =
				stage === "操作の実行"
					? "操作結果を確認できませんでした。再度依頼する前に一覧を確認してください。"
					: message;
			return `【${label}${detail ? `／${detail}` : ""}】${guidance}（確認コード ${reference}）`;
		},
		operation(changing: boolean, ok?: boolean) {
			if (changing) trace.operation = ok === undefined ? "attempt" : ok ? "returned" : "failed";
			if (ok === false) trace.failure ??= changing ? "operation" : "read";
		},
		beginDelivery() {
			sending = true;
			trace.delivery = "unknown";
		},
		get sending() {
			return sending;
		},
		routing,
		context,
		usage: new TurnUsage(receivedAt === undefined ? 0 : receivedAt + 45000),
		tool,
		trace,

		evidence,
		unavailable: (area: Area) => {
			delete observed[area];
		},
		observations: (generated: boolean) => (generated ? observed : null),
	};
}
export function finishTrace(
	trace: ConversationLog["trace"],
	generated: boolean,
	commit: boolean,
	operation: boolean,
	question: boolean,
): ConversationLog["trace"]["stop"] {
	if (!generated) return "failure";
	if (trace.reads.assets?.includes("included") && commit)
		return trace.reads.search ? "search" : "plain";
	if (commit && (trace.reads.assets?.includes("direct") || trace.purpose === "memories"))
		return "direct";
	if (commit || operation) return "operation";
	if (trace.reads.search) return "search";
	return question ? "clarify" : "plain";
}
export type ConversationLog = ReturnType<typeof conversationLog>;
