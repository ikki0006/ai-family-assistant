import { nextBriefing } from "../../shared/briefings";
import { eraseRequest } from "../application/conversation/confirmation";
import type { IncomingText } from "../application/conversation/respond-to-mention";
import { type ResearchChoice, resolveResearchChoice } from "../application/jobs/approve-research";
import { resolveSpaceChoice } from "../application/jobs/spaces";
import { manageLists } from "../application/lists/manage-lists";
import { saveFact } from "../application/memory/remember-text";
import type { ReplyChoice } from "../application/ports/quick-reply";
import type { ReplySender } from "../application/ports/reply-sender";
import { changeSettings } from "../application/proactive/preferences";
import { manageSchedule } from "../application/schedules/manage-schedule";
import { manageTasks } from "../application/tasks/manage-tasks";
import { reactions } from "../domain/proactive/schedule";
import type { FamilyDeliveries } from "../infrastructure/memory/delivery-log";
import type { QuickReplies } from "../infrastructure/memory/quick-replies";
import type { SessionConversationStore } from "../infrastructure/memory/session-conversation-store";
import { briefingSettings } from "../infrastructure/persistence/d1/briefings";
import { createFamilyLists } from "../infrastructure/persistence/d1/family-lists";
import { createFamilyTasks, familyTasksReady } from "../infrastructure/persistence/d1/family-tasks";
import { createImprovementRepository } from "../infrastructure/persistence/d1/improvement-repository";
import { createLongTermMemory } from "../infrastructure/persistence/d1/long-term-memory";
import { calendarChanges } from "./calendar-changes";
import type { ConversationMemory } from "./conversation-memory";
import type { Bindings } from "./create-app";
import { approveRule } from "./memory-rules";
import { scheduleRepositories } from "./plan-tool-turn";

// Consume a button once on the family agent's lock. Only conversation answers
// and explicit improvement approvals continue through the normal message path.
export class LinePostbacks {
	constructor(
		private readonly bindings: () => Bindings,
		private readonly store: SessionConversationStore,
		private readonly quickReplies: QuickReplies,
		private readonly deliveries: FamilyDeliveries,
		private readonly memory: ConversationMemory,
		private readonly storage: Pick<DurableObjectStorage, "transactionSync">,
		private readonly locked: <T>(fn: () => Promise<T>) => Promise<T>,
		private readonly finance: (
			message: IncomingText,
			choice: import("../application/ports/quick-reply").FinanceButton,
		) => Promise<void>,
		private readonly immediateSender: (message: IncomingText) => ReplySender,
	) {}
	private get env() {
		return this.bindings();
	}
	// Called by the ordinary answer commit under the same family lock as a button click.
	decline(button: string, speaker: string) {
		const choice = this.quickReplies.consume(button, speaker, Date.now());
		if (choice?.kind === "briefing" && choice.reaction === "dismiss")
			return this.respondToSuggestion(choice);
		return "この声かけの受付は終了しました。";
	}
	private respondToSuggestion(
		choice: Extract<ReplyChoice, { kind: "briefing" }> & { origin?: string },
	) {
		const ok =
			choice.origin &&
			this.store.threads.anchor(choice.origin) &&
			this.deliveries.react(choice.slot, choice.reaction, Date.now());
		const reply = ok && reactions.find((r) => r.value === choice.reaction)?.reply;
		return reply || "この声かけの受付は終了しました。";
	}
	async resolve(incoming: IncomingText, group: string): Promise<IncomingText | null> {
		let message = incoming;
		const choice = await this.locked(async () =>
			this.quickReplies.consume(message.postback ?? "", message.speaker, Date.now()),
		);
		if (!choice || (choice.kind === "improvement" && !this.env.DB)) {
			message = { ...message, text: "期限切れまたは無効なボタンの選択" };
			await this.immediateSender(message).reply(
				message.replyToken,
				"この選択は期限切れ・処理済み、または別の人への質問です。もう一度話しかけてください。",
			);
			return null;
		}
		if (choice.origin)
			message = { ...message, quotedMessageId: choice.origin, text: choice.label ?? "" };
		switch (choice.kind) {
			case "finance":
				await this.locked(() => this.finance(message, choice));
				break;
			case "conversation":
				return this.choiceMessage(message, choice);
			case "improvement": {
				if (choice.approve) return this.choiceMessage(message, choice);
				const db = this.env.DB;
				if (!db) return null;
				const cancelled = await createImprovementRepository(db).cancel(
					group,
					choice.id,
					choice.version,
				);
				await this.immediateSender(message).reply(
					message.replyToken,
					cancelled ? "改善依頼をキャンセルしました。" : "この依頼はすでに処理されています。",
				);
				break;
			}
			case "briefing":
				await this.locked(async () => {
					await this.immediateSender(message).reply(
						message.replyToken,
						this.respondToSuggestion(choice),
					);
				});
				break;
			case "job_answer":
				await this.locked(async () => {
					const ok = this.store.threads.jobs.resume(
						choice.id,
						choice.index,
						choice.choice,
						Date.now(),
						choice.round,
					);
					await this.immediateSender(message).reply(
						message.replyToken,
						ok ? "ありがとうございます。続きを進めます。" : "この質問は終了しています。",
					);
				});
				break;
			case "revision":
			case "research":
			case "space":
			case "destinations":
				await this.locked(() => this.researchChoice(message, choice));
				break;
			case "delete_thread":
				await this.locked(async () => {
					const result = await this.deleteTopic(group, choice);
					await this.immediateSender(message).reply(message.replyToken, result);
				});
				break;
			case "change":
			case "erase":
				await this.confirmPostback(message, group, choice);
				break;
			case "task_complete":
				await this.completeTaskChoice(message, group, choice);
				break;
			case "collection_delete":
				await this.deleteCollectionChoice(message, group, choice);
				break;
			default:
				choice satisfies never;
		}
		return null;
	}
	private async researchChoice(
		message: IncomingText,
		choice: ResearchChoice & {
			origin?: string;
		},
	) {
		await this.store.prune(Date.now());
		const sender = this.immediateSender(message);
		const thread = choice.origin && this.store.threads.anchor(choice.origin);
		const jobs = this.store.threads.jobs;
		if (!thread || !message.speaker)
			return sender.reply(message.replyToken, "この確認は無効です。もう一度依頼してください。");
		const menu = this.storage.transactionSync(() =>
			choice.kind === "space"
				? resolveSpaceChoice(this.store, choice, Date.now())
				: resolveResearchChoice(jobs, choice, thread, Date.now()),
		);
		await sender.reply(
			message.replyToken,
			menu.text,
			menu.options ? this.quickReplies.issue(menu.options, message.speaker, Date.now()) : undefined,
		);
	}

	private choiceMessage(
		message: IncomingText,
		choice: Extract<ReplyChoice, { kind: "conversation" | "improvement" }>,
	): IncomingText {
		return {
			...message,
			...(choice.kind === "conversation" && choice.anchor
				? { quotedMessageId: choice.anchor }
				: {}),
			mentioned: true,
			text:
				choice.kind === "improvement"
					? `改善承認 ${choice.id} ${choice.version}`
					: choice.anchor
						? `選択した回答: ${choice.text}`
						: `「${choice.question}」への回答: ${choice.text}`,
		};
	}
	private async completeTaskChoice(
		message: IncomingText,
		group: string,
		choice: Extract<ReplyChoice, { kind: "task_complete" }>,
	) {
		const text = await this.locked(async () => {
			if (choice.owner !== message.speaker)
				return "この完了ボタンは別の担当者の分です。自分のボタンを選んでください。";
			if (!this.env.DB || !(await familyTasksReady(this.env.DB))) return "タスク機能は準備中です。";
			return manageTasks(
				createFamilyTasks(this.env.DB),
				group,
				message.eventId ?? "",
				{ op: "complete", id: choice.taskId, occurrenceId: choice.occurrenceId },
				choice.owner,
				[],
				Date.now(),
			);
		});
		await this.immediateSender(message).reply(message.replyToken, text);
	}
	private async deleteCollectionChoice(
		message: IncomingText,
		group: string,
		choice: Extract<ReplyChoice, { kind: "collection_delete" }>,
	) {
		const response = await this.locked(async () =>
			choice.approve && this.env.DB
				? (
						await manageLists(
							createFamilyLists(this.env.DB),
							group,
							message.eventId ?? "",
							{ op: "delete", listId: choice.listId },
							choice.version,
							true,
						)
					).text
				: "リストの削除をキャンセルしました。",
		);
		await this.immediateSender(message).reply(message.replyToken, response);
	}
	private async confirmErase(
		message: IncomingText,
		group: string,
		choice: Extract<ReplyChoice, { kind: "erase" }>,
		sender: ReplySender,
	) {
		const { text, memory } = choice;
		const incoming = {
			...message,
			mentioned: true,
			text: text === "履歴リセット" ? "記憶全消去" : text,
		};
		if (!eraseRequest(incoming.text)) return;
		const now = Date.now();
		if (!(await this.memory.handleProfileCommand(incoming, group, now, sender)))
			await this.memory.handleMemoryCommand(incoming, group, now, sender, memory);
	}
	private async confirmPostback(
		message: IncomingText,
		group: string,
		choice: Extract<ReplyChoice, { kind: "change" | "erase" }> & { origin?: string },
	) {
		const sender = this.immediateSender(message);
		await this.locked(async () => {
			if (!choice.approve) {
				await sender.reply(message.replyToken, "キャンセルしました。");
				return;
			}

			const db = this.env.DB;
			if (!db || !message.eventId || !message.speaker) {
				await sender.reply(message.replyToken, "操作に必要な情報を確認できませんでした。");
				return;
			}
			const now = Date.now();
			if (choice.origin && !this.store.threads.anchor(choice.origin))
				return sender.reply(message.replyToken, "元の確認が取り消されたため、操作していません。");
			if (choice.kind === "erase" && choice.stamp !== this.store.threads.jobs.spaces.stamp())
				return sender.reply(message.replyToken, "資料が変更されました。もう一度確認してください。");
			if (choice.kind === "erase") return this.confirmErase(message, group, choice, sender);
			await sender.reply(
				message.replyToken,
				await this.applyChange(db, group, message.speaker, message.eventId, choice.change, now),
			);
		});
	}
	private async applyChange(
		db: D1Database,
		group: string,
		actor: string,
		eventId: string,
		change: Extract<ReplyChoice, { kind: "change" }>["change"],
		now: number,
	) {
		if (change.type === "memory")
			return (
				(await saveFact(
					createLongTermMemory(db),
					group,
					now,
					"family",
					change.source,
					change.text,
					() => this.store.hasUserMessage(change.source),
				)) ?? "元の依頼が取り消されたため保存していません。"
			);
		if (change.type === "rule")
			return approveRule(db, group, change, now, () => this.store.hasUserMessage(change.source));
		if (change.type === "preferences") {
			if (!this.store.hasUserMessage(change.source))
				return "元の依頼が取り消されたため設定は変更していません。";
			const result = await changeSettings(
				briefingSettings(db, group),
				change.version,
				change.patch,
			);
			return result
				? `家族の設定を保存しました。\n${nextBriefing(result, now)}`
				: "設定が更新されています。もう一度変更内容を教えてください。";
		}
		if (change.type === "calendar") {
			const service = calendarChanges(this.env, group, actor);
			if (!service) return "編集に必要な設定を確認できませんでした。";
			return service.apply(change, () => this.store.hasUserMessage(change.source));
		}
		return change.type === "schedule"
			? await manageSchedule(
					{
						...scheduleRepositories(db),
						group,
						actor,
						now,
						channel: "line",
						onRegistration: (event, result) => this.store.reviews.registration(event, result),
					},
					change.command,
				)
			: (
					await manageLists(
						createFamilyLists(db),
						group,
						eventId,
						change.collection,
						change.version,
					)
				).text;
	}
	private async deleteTopic(
		group: string,
		choice: Extract<ReplyChoice, { kind: "delete_thread" }>,
	) {
		if (!choice.approve) return "キャンセルしました。";
		if (!this.env.DB) return "記憶の保存先を確認できませんでした。";
		if (choice.stamp !== this.store.threads.jobs.spaces.stamp())
			return "資料が変更されました。もう一度確認してください。";
		if (!(await this.store.deleteThread(choice.id, choice.version, Date.now())))
			return "話題が更新または削除されました。一覧から選び直してください。";
		await this.memory.flushMemoryDeletions(group);
		return "話題を削除しました。";
	}
}
