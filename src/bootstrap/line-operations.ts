import type { ConversationOperation } from "../application/agent/run-agent";
import { confirmOptions } from "../application/conversation/confirmation";
import { handleImprovement } from "../application/improvements/handle-improvement";
import { invalidResearch, proposeResearch } from "../application/jobs/propose-research";
import { manageLists } from "../application/lists/manage-lists";
import type { GenerationJob } from "../application/ports/generation-queue";
import type { Improvement } from "../application/ports/improvement-repository";
import type { QuickReply } from "../application/ports/quick-reply";

import { createImprovementDispatcher } from "../infrastructure/github/improvement-dispatcher";
import type { QuickReplies } from "../infrastructure/memory/quick-replies";
import type { SessionConversationStore } from "../infrastructure/memory/session-conversation-store";
import { createFamilyLists } from "../infrastructure/persistence/d1/family-lists";
import { createImprovementRepository } from "../infrastructure/persistence/d1/improvement-repository";
import type { Bindings } from "./create-app";
import { documentLink } from "./document-link";

interface OperationContext {
	latestText: string;
	thread: string;
	job: GenerationJob;
	owner: string;
	listVersion: number;
}
type OperationOutcome = { text: string; choices: string[]; buttons: QuickReply[] | undefined };

export class LineOperations {
	constructor(
		private bindings: () => Bindings,
		private store: SessionConversationStore,
		private quickReplies: QuickReplies,
	) {}
	private get env() {
		return this.bindings();
	}
	improvementButtons(request: Improvement): QuickReply[] {
		return this.quickReplies
			.issue(
				[true, false].map((approve) => ({
					label: approve ? "承認してPR作成" : "キャンセル",
					choice: {
						kind: "improvement" as const,
						id: request.id,
						version: request.version,
						approve,
					},
				})),
				null,
				Date.now(),
				24 * 3600000,
			)
			.map((button) => ({ ...button, presentation: "improvement" as const }));
	}
	private proposeResearch(
		request: import("../application/ports/quick-reply").ResearchAction,
		context: OperationContext,
	): OperationOutcome {
		const { thread, latestText, owner, job } = context;
		const now = Date.now();
		const menu =
			owner === "unknown"
				? invalidResearch
				: proposeResearch(request, this.store.threads.jobs, {
						thread,
						latestText,
						now,
						quote: job.quotedMessageId,
						link: documentLink(latestText, this.env.MCP_RESOURCE),
						searchAvailable: !!this.env.TAVILY_API_KEY?.trim(),
					});
		return {
			text: menu.text,
			choices: [],
			buttons: menu.options ? this.quickReplies.issue(menu.options, owner, now) : undefined,
		};
	}
	async applyOperation(
		operation: ConversationOperation | undefined,
		context: OperationContext,
		choices: string[],
		commit?: () => Promise<string>,
	): Promise<OperationOutcome | null> {
		if (commit) return { text: await commit(), choices: [], buttons: undefined };
		if (!operation) return null;
		const db = this.env.DB;
		if (!db) return null;
		if (operation.action === "research") return this.proposeResearch(operation.request, context);
		if (operation.action === "confirm_change") {
			const buttons = this.quickReplies.issue(
				confirmOptions("実行する", (approve) => ({
					kind: "change",
					change: operation.change,
					approve,
				})),
				context.owner,
				Date.now(),
			);
			return { text: operation.question, choices: [], buttons };
		}
		if (operation.action === "collection")
			return this.applyCollection(db, operation.collection, context, choices);
		if (operation.action === "improve")
			return this.proposeImprovement(db, operation, context.job, choices);
		return { text: operation.question, choices: operation.choices, buttons: undefined };
	}

	private async applyCollection(
		db: D1Database,
		collection: Extract<ConversationOperation, { action: "collection" }>["collection"],
		context: OperationContext,
		choices: string[],
	): Promise<OperationOutcome> {
		const { job, owner, listVersion } = context;
		const result = await manageLists(
			createFamilyLists(db),
			job.groupId,
			job.eventId,
			collection,
			listVersion,
		);
		const confirmation = result.confirm;
		const buttons = confirmation
			? this.quickReplies.issue(
					[true, false].map((approve) => ({
						label: approve ? "リストを削除" : "キャンセル",
						choice: { kind: "collection_delete" as const, ...confirmation, approve },
					})),
					owner,
					Date.now(),
				)
			: undefined;
		return { text: result.text, choices, buttons };
	}

	private async proposeImprovement(
		db: D1Database,
		operation: Extract<ConversationOperation, { action: "improve" }>,
		job: GenerationJob,
		choices: string[],
	): Promise<OperationOutcome> {
		let buttons: QuickReply[] | undefined;
		if (!this.env.GH_IMPROVEMENT_TOKEN)
			return { text: "自動改善の設定がまだ完了していません。", choices, buttons };
		const text =
			(await handleImprovement(
				{ text: `改善: ${operation.specification}`, groupId: job.groupId, eventId: job.eventId },
				{
					repository: createImprovementRepository(db),
					dispatcher: createImprovementDispatcher(this.env.GH_IMPROVEMENT_TOKEN),
					onProposal: (request) => {
						buttons = this.improvementButtons(request);
					},
				},
			)) ?? "";
		return { text, choices, buttons };
	}
}
