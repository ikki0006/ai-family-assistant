import { DurableObject } from "cloudflare:workers";
import { Lifecycle } from "agents/lifecycle";
import { Sessions } from "agents/sessions";
import type { ConversationOperation } from "../application/agent/run-agent";
import {
	addressQuestion,
	confirmOptions,
	eraseRequest,
} from "../application/conversation/confirmation";
import type { ConversationSnapshot } from "../application/conversation/conversation";
import { isBareUrl } from "../application/conversation/message-url";
import { explicitReminderRequest } from "../application/conversation/participation";
import { isQuestionReply } from "../application/conversation/read-link";
import { receiveConversation } from "../application/conversation/receive-conversation";
import {
	type IncomingText,
	createRespondToMention,
} from "../application/conversation/respond-to-mention";
import { handleImprovement } from "../application/improvements/handle-improvement";
import { manageResearch } from "../application/jobs/manage-research";
import {
	type RevisionRequest,
	revisionApproval,
	revisionChoices,
	revisionTerm,
} from "../application/jobs/revisions";
import { destinations, researchMenu, spaceCommand } from "../application/jobs/spaces";
import { manageLists } from "../application/lists/manage-lists";
import {
	memoryCommand,
	memoryInventory,
	relevantMemories,
	scheduleInventory,
} from "../application/memory/memory-commands";
import { organizeMemory } from "../application/memory/organize-memory";
import { rememberText } from "../application/memory/remember-text";
import { analyzePhoto } from "../application/photos/analyze-photo";
import { type GenerationJob, generationInWindow } from "../application/ports/generation-queue";
import type { Improvement } from "../application/ports/improvement-repository";
import type { LongTermMemory } from "../application/ports/long-term-memory";
import type { MemoryJob } from "../application/ports/long-term-memory";
import type { ReplyChoice } from "../application/ports/quick-reply";
import type { QuickReply } from "../application/ports/quick-reply";
import type { ReadTool } from "../application/ports/read-tools";
import type { ReminderJob } from "../application/ports/reminder-repository";
import type { ReplySender } from "../application/ports/reply-sender";
import { manageProfile, parseProfileCommand } from "../application/profiles/manage-profile";
import { isAssistantCall } from "../application/prompts/identity";
import { deliverReminder } from "../application/reminders/deliver-reminder";
import { type ScheduleCommand, manageSchedule } from "../application/schedules/manage-schedule";
import { deliverTasks } from "../application/tasks/deliver-tasks";
import { manageTasks } from "../application/tasks/manage-tasks";
import { threadCommand } from "../application/threads/manage-threads";
import { scheduleHelp } from "../application/tools/registry";
import { researchOverview } from "../domain/jobs/overview";
import { describePlan, validPlan } from "../domain/jobs/research";
import { createGeminiTextGenerator } from "../infrastructure/ai/gemini-text-generator";
import { createImprovementDispatcher } from "../infrastructure/github/improvement-dispatcher";
import { createLineAnswerSender } from "../infrastructure/line/answer-sender";
import { createLineImageReader } from "../infrastructure/line/image-content";
import { createLinePushSender } from "../infrastructure/line/push-sender";
import { createLineReplySender } from "../infrastructure/line/reply-sender";
import { PendingQuestions } from "../infrastructure/memory/pending-questions";
import { PhotoReferences } from "../infrastructure/memory/photo-references";
import { QuickReplies } from "../infrastructure/memory/quick-replies";
import { SessionConversationStore } from "../infrastructure/memory/session-conversation-store";
import {
	conversationLog,
	diagnostics,
	reportMigration,
} from "../infrastructure/observability/diagnostics";
import { createFamilyLists } from "../infrastructure/persistence/d1/family-lists";
import { createFamilyProfiles } from "../infrastructure/persistence/d1/family-profiles";
import { createFamilyTasks, familyTasksReady } from "../infrastructure/persistence/d1/family-tasks";
import { createGarbageScheduleStore } from "../infrastructure/persistence/d1/garbage-schedule";
import { createGenerationClaims } from "../infrastructure/persistence/d1/generation-claims";
import { createImprovementRepository } from "../infrastructure/persistence/d1/improvement-repository";
import { createLongTermMemory } from "../infrastructure/persistence/d1/long-term-memory";
import { createReminderRepository } from "../infrastructure/persistence/d1/reminders";
import { createGenerationQueue } from "../infrastructure/queue/generation-queue";
import { reserveSearch } from "../infrastructure/search/search-quota";
import { ConversationPlanner } from "./conversation-planner";
import type { Bindings } from "./create-app";
import { documentLink } from "./document-link";
import { familyMode } from "./mcp";
import { scheduleRepositories } from "./plan-tool-turn";
import { routeThread } from "./route-thread";
import { runResearch } from "./run-research";
import { pendingChoices } from "./workflow";

interface OperationContext {
	latestText: string;
	thread: string;
	job: GenerationJob;
	owner: string;
	listVersion: number;
}
type OperationOutcome = { text: string; choices: string[]; buttons: QuickReply[] | undefined };

export class FamilyConversationAgent extends DurableObject<Bindings> {
	readonly sessions = new Sessions();
	readonly lifecycle = Lifecycle.install(this).use(this.sessions);
	private readonly store = new SessionConversationStore(this.ctx.storage.sql, this.sessions);
	private readonly quickReplies = new QuickReplies(this.ctx.storage.sql);
	private readonly questions = new PendingQuestions(this.ctx.storage.sql);
	private readonly photos = new PhotoReferences(this.ctx.storage.sql);
	private organizing = false;
	private serial: Promise<unknown> = Promise.resolve();
	private locked<T>(fn: () => Promise<T>): Promise<T> {
		const next = this.serial.then(fn, fn);
		this.serial = next.catch(() => {});
		return next;
	}
	private generator(timeoutMs = 120_000, tools: ReadTool[] = [], log = diagnostics) {
		if (!this.env.AI || !this.env.AI_GATEWAY_ID) throw new Error("Missing AI configuration");
		return createGeminiTextGenerator(this.env.AI, this.env.AI_GATEWAY_ID, log, timeoutMs, tools);
	}
	private improvementButtons(request: Improvement): QuickReply[] {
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
	async receive(inbound: IncomingText): Promise<void> {
		let message = inbound;
		const group = this.env.LINE_ALLOWED_GROUP_ID?.trim();
		if (!group || message.groupId !== group || message.chatType !== "group") return;
		if (message.unsend && message.messageId)
			await this.locked(async () => this.photos.forget(message.messageId ?? ""));
		if (message.image) {
			await this.receivePhoto(message, group);
			return;
		}

		if (message.postback) {
			const resolved = await this.resolvePostback(message, group);
			if (!resolved) return;
			message = resolved;
		}
		if (message.mentioned && !message.unsend && /^改善承認(?:\s|$)/.test(message.text.trim())) {
			await this.approveImprovement(message, group);
			return;
		}
		await this.locked(async () => {
			const now = Date.now();
			const incoming = this.prepareIncoming(message, now);
			await this.ctx.storage.setAlarm(Date.now() + 3600000);
			await this.flushMemoryDeletions(group);
			const sender = this.immediateSender(incoming);
			const respond = createRespondToMention(
				sender,
				group,
				this.env.AI && this.env.AI_GATEWAY_ID ? this.generator() : undefined,
				diagnostics,
				createGenerationQueue(this.env.JOBS_QUEUE),
			);
			if (
				incoming.mentioned &&
				!incoming.unsend &&
				/^(?:予定の)?ツール一覧[?？]?$/.test(incoming.text.trim())
			) {
				await sender.reply(
					incoming.replyToken,
					scheduleHelp(
						incoming.text.trim().startsWith("ツール"),
						Boolean(this.env.TAVILY_API_KEY?.trim()),
					),
				);
				return;
			}
			if (await this.handleThreadCommand(message, now, sender)) return;
			if (await this.askBeforeErase(incoming, now, sender)) return;
			if (await this.handleProfileCommand(incoming, group, now, sender)) return;
			if (await this.handleMemoryCommand(incoming, group, now, sender)) return;
			await receiveConversation(this.store, group, respond, sender)(incoming);
			await this.flushMemoryDeletions(group);
		});
	}
	private async receivePhoto(message: IncomingText, group: string) {
		if (!message.messageId || !message.eventId || message.occurredAt === undefined) return;
		await this.locked(async () => {
			const now = Date.now();
			this.photos.record(message.messageId ?? "", message.occurredAt ?? now, now);
			if (!this.photos.request(message.eventId ?? "", message.messageId ?? "", now)) return;
			await this.ctx.storage.setAlarm(now + 3600000);
			await createGenerationQueue(this.env.JOBS_QUEUE).enqueue({
				eventId: message.eventId ?? "",
				groupId: group,
				imageId: message.messageId ?? "",
				text: "",
				replyToken: message.replyToken,
				receivedAt: now,
			});
		});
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
	private async handleThreadCommand(message: IncomingText, now: number, sender: ReplySender) {
		if (
			!message.mentioned ||
			message.unsend ||
			message.postback ||
			!message.speaker ||
			message.speaker === "unknown"
		)
			return false;
		const menu = spaceCommand(message.text, this.store.threads.jobs.spaces, message.messageId);
		if (menu) {
			await sender.reply(
				message.replyToken,
				menu.text,
				menu.options ? this.quickReplies.issue(menu.options, message.speaker, now) : undefined,
			);
			return true;
		}
		if (message.text.trim() === "回答待ち") {
			const { text, buttons } = pendingChoices(
				this.store.threads.jobs.list(),
				this.quickReplies,
				now,
			);
			await createLineReplySender(
				this.env.LINE_CHANNEL_ACCESS_TOKEN ?? "",
				fetch,
				diagnostics,
			).reply(message.replyToken, text, buttons);
			return true;
		}
		if (!/^(話題|スレッド)/.test(message.text.trim())) return false;
		await this.store.prune(now);
		const command = threadCommand(message.text, this.store.threads);
		if (!command) return false;
		const { text, target } = command;
		const buttons = target
			? this.quickReplies.issue(
					confirmOptions("削除する", (approve) => ({
						kind: "delete_thread",
						stamp: this.store.threads.jobs.spaces.stamp(),
						id: target.id,
						version: target.version,
						approve,
					})),
					message.speaker,
					now,
				)
			: undefined;
		await sender.reply(
			message.replyToken,
			target ? `${text}\n保存済みの関連資料と派生版も削除されます。` : text,
			buttons,
		);
		return true;
	}
	private async askBeforeErase(incoming: IncomingText, now: number, sender: ReplySender) {
		if (!incoming.mentioned || incoming.unsend) return false;
		const request = eraseRequest(incoming.text);
		if (!request) return false;
		if (!incoming.speaker || incoming.speaker === "unknown") {
			await sender.reply(incoming.replyToken, "発言者を確認できないため削除できません。");
			return true;
		}
		const buttons = this.quickReplies.issue(
			confirmOptions("削除する", (approve) => ({
				kind: "erase",
				stamp: this.store.threads.jobs.spaces.stamp(),
				text: incoming.text.trim(),
				personal: request.personal,
				approve,
			})),
			incoming.speaker,
			now,
		);
		await sender.reply(
			incoming.replyToken,
			`${request.subject}を削除しますか？この操作は元に戻せません。\n${this.eraseScope(incoming.text)}`,
			buttons,
		);
		return true;
	}

	private eraseScope(text: string) {
		if (
			text.trim() === "履歴リセット" ||
			memoryCommand(text)?.type === "clear" ||
			parseProfileCommand(text)?.type === "clear"
		)
			return "全スペース・全資料・実行結果も削除されます。";
		return "削除対象の依頼から作った資料と派生版も削除されます。";
	}
	private async confirmErase(
		message: IncomingText,
		group: string,
		text: string,
		sender: ReplySender,
	) {
		const incoming = {
			...message,
			mentioned: true,
			text: text === "履歴リセット" ? "記憶全消去" : text,
		};
		if (!eraseRequest(incoming.text)) return;
		const now = Date.now();
		if (!(await this.handleProfileCommand(incoming, group, now, sender)))
			await this.handleMemoryCommand(incoming, group, now, sender);
	}
	private async confirmPostback(
		message: IncomingText,
		group: string,
		choice: Extract<ReplyChoice, { kind: "change" | "erase" | "dismiss" }>,
	) {
		const sender = this.immediateSender(message);
		await this.locked(async () => {
			if (choice.kind === "dismiss") {
				const id = this.store.threads.questionFor(choice.anchor);
				if (id) this.closeQuestion(id);
				await sender.reply(message.replyToken, "了解です。操作はしません。");
				return;
			}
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
			if (choice.kind === "erase" && choice.stamp !== this.store.threads.jobs.spaces.stamp())
				return sender.reply(message.replyToken, "資料が変更されました。もう一度確認してください。");
			if (choice.kind === "erase") return this.confirmErase(message, group, choice.text, sender);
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
		return change.type === "schedule"
			? await manageSchedule(
					{ ...scheduleRepositories(db), group, actor, now, channel: "line" },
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
	private async replyDeleteTopic(
		group: string,
		choice: Extract<ReplyChoice, { kind: "delete_thread" }>,
		message: IncomingText,
	) {
		await this.locked(async () => {
			const result = await this.deleteTopic(group, choice);
			await this.immediateSender(message).reply(message.replyToken, result);
		});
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
		await this.flushMemoryDeletions(group);
		return "話題を削除しました。";
	}
	private async resolvePostback(
		incoming: IncomingText,
		group: string,
	): Promise<IncomingText | null> {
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
		if (choice.kind === "job_answer") {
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
			return null;
		}
		if (isResearchChoice(choice)) {
			await this.locked(() => this.researchChoice(message, choice));
			return null;
		}
		if (choice.kind === "delete_thread") {
			await this.replyDeleteTopic(group, choice, message);
			return null;
		}
		if (isConfirmation(choice)) {
			await this.confirmPostback(message, group, choice);
			return null;
		}
		if (choice.kind === "task_complete") {
			await this.completeTaskChoice(message, group, choice);
			return null;
		}
		if (choice.kind === "improvement" && !choice.approve && this.env.DB) {
			const cancelled = await createImprovementRepository(this.env.DB).cancel(
				group,
				choice.id,
				choice.version,
			);
			await this.immediateSender(message).reply(
				message.replyToken,
				cancelled ? "改善依頼をキャンセルしました。" : "この依頼はすでに処理されています。",
			);
			return null;
		}
		if (choice.kind === "collection_delete") {
			await this.deleteCollectionChoice(message, group, choice);
			return null;
		}
		return this.choiceMessage(message, choice);
	}
	private async researchChoice(
		message: IncomingText,
		choice: Extract<ReplyChoice, { kind: "research" | "space" | "destinations" | "revision" }> & {
			origin?: string;
		},
	) {
		await this.store.prune(Date.now());
		const sender = this.immediateSender(message);
		const thread = choice.origin && this.store.threads.anchor(choice.origin);
		const jobs = this.store.threads.jobs;
		if (!thread || !message.speaker)
			return sender.reply(message.replyToken, "この確認は無効です。もう一度依頼してください。");
		if (choice.kind === "destinations") {
			const menu = destinations(jobs.spaces, choice.request, choice.offset);
			return sender.reply(
				message.replyToken,
				menu.text,
				this.quickReplies.issue(menu.options ?? [], message.speaker, Date.now()),
			);
		}
		if (choice.kind === "space") {
			const response = this.ctx.storage.transactionSync(() => this.spaceAction(choice));
			return sender.reply(message.replyToken, response);
		}
		const review = this.revisionReview(choice);
		if (review)
			return sender.reply(
				message.replyToken,
				review.text,
				review.options
					? this.quickReplies.issue(review.options, message.speaker, Date.now())
					: undefined,
			);
		if (choice.kind === "revision") return;
		if (!choice.approve && "plan" in choice.request && choice.request.proactive)
			jobs.dismiss(thread, Date.now());
		const answer = choice.approve
			? this.ctx.storage.transactionSync(() => this.confirmResearch(thread, choice))
			: "調査の変更はありません。";
		await sender.reply(message.replyToken, answer);
	}

	private revisionReview(choice: Extract<ReplyChoice, { kind: "revision" | "research" }>) {
		const { request } = choice;
		if (!("plan" in request) || !("update" in request.plan) || !request.plan.update?.space) return;
		if (choice.kind === "research" && !choice.approve) return;
		const ref = request.plan.update;
		const [row] = this.store.threads.jobs.documents.search("", ref.key);
		if (!row || row.update.space !== ref.space)
			return {
				text: "保存先または資料が削除されました。資料一覧を確認してください。",
				options: undefined,
			};
		const changed = ref.version !== row.update.version || ref.parent !== row.update.parent;
		if (changed && request.plan.restore)
			return {
				text: "最新版が変わりました。版履歴を確認してから復元を依頼し直してください。",
				options: undefined,
			};
		if (changed || choice.kind === "revision") return revisionApproval(request, row, changed);
	}
	private spaceAction(choice: Extract<ReplyChoice, { kind: "space" }>) {
		if (!choice.approve) return "キャンセルしました。";
		const { change, stamp } = choice;
		if (!this.store.applySpaceChange(change, stamp, Date.now()))
			return "対象が変わったか、移行・更新中です。一覧から確認し直してください。";
		if (change.kind === "create") return "スペースを作成しました。";
		if (change.kind === "file") return "資料をすべての版とともに保存しました。";
		return change.kind === "deleteSpace" ? "スペースを削除しました。" : "資料を削除しました。";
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
	private async approveImprovement(message: IncomingText, group: string) {
		await this.ctx.storage.setAlarm(Date.now() + 3600000);
		let response = "自動改善の設定がまだ完了していません。";
		let buttons: QuickReply[] | undefined;
		if (this.env.DB && this.env.GH_IMPROVEMENT_TOKEN && message.eventId) {
			try {
				response =
					(await handleImprovement(
						{
							text: message.text,
							groupId: group,
							eventId: message.eventId,
						},
						{
							repository: createImprovementRepository(this.env.DB),
							onProposal: (request) => {
								buttons = this.improvementButtons(request);
							},
							dispatcher: createImprovementDispatcher(this.env.GH_IMPROVEMENT_TOKEN),
						},
					)) ?? "改善内容をもう一度送って、確認ボタンを選んでください。";
			} catch {
				response = "改善依頼の処理に失敗しました。GitHubの実行状況を確認してください。";
			}
		}
		await this.immediateSender(message).reply(message.replyToken, response, buttons);
	}
	// Dedicated RPC so a previous Worker cannot silently ignore the new claim protocol.
	async answerQueuedText(job: GenerationJob): Promise<void> {
		if (job.imageId || !job.memory || !generationInWindow(job.receivedAt, Date.now())) return;
		return this.answerText(job, true);
	}
	async answer(job: GenerationJob): Promise<void> {
		if (job.imageId) {
			await this.answerPhoto(job);
			return;
		}
		return this.answerText(job, false);
	}
	private async answerText(job: GenerationJob, queued: boolean) {
		if (job.groupId !== this.env.LINE_ALLOWED_GROUP_ID?.trim() || !job.memory) return;
		const reference = job.memory;
		const log = conversationLog();
		const snapshot = await this.locked(async () => {
			await this.flushMemoryDeletions(job.groupId);
			const current = await this.store.snapshot(reference, Date.now()).catch(() => {
				log.failure("conversation_snapshot_failed");
				throw new Error("Conversation snapshot unavailable");
			});
			if (!current || !queued) return current;
			const now = Date.now();
			if (!generationInWindow(job.receivedAt, now)) return null;
			if (!this.env.DB) throw Error("Missing generation database");
			// Only idempotent cleanup and snapshot reads precede this permanent barrier.
			return (await createGenerationClaims(this.env.DB).claim(job.eventId, now)) ? current : null;
		});
		if (!snapshot) return;
		const quoted = job.quotedMessageId && this.photos.quoted(job.quotedMessageId, Date.now());
		if (quoted) return this.answerPhotoQuestion(job, snapshot, quoted);
		const followup = await this.classifyFollowup(job, snapshot, log);
		if (!followup) return;
		const routed = await routeThread(
			this.env,
			this.store,
			job,
			snapshot,
			(fn) => this.locked(fn),
			log,
			this.photos.candidates(snapshot.messages.at(-1)?.occurredAt ?? 0, Date.now()),
			followup === "history",
		);
		if (routed && this.suggestionBlocked(routed)) return;
		if (!routed || this.suggestionLimited(routed.mode)) return;
		if (routed.photo) return this.answerPhotoQuestion(job, snapshot, routed.photo);
		let sentId: string | undefined;
		const sender = createLineAnswerSender(
			this.env.LINE_CHANNEL_ACCESS_TOKEN ?? "",
			job,
			fetch,
			log,
			Date.now,
			async (id) => {
				sentId = id;
			},
		);
		const planner = new ConversationPlanner(
			this.env,
			log,
			this.store,
			this.questions,
			(timeout, tools) => this.generator(timeout, tools, log),
			() => this.locked(async () => reserveSearch(this.ctx.storage.sql, Date.now())),
		);
		const prepared = await planner.prepareAnswer(
			job,
			routed.snapshot,
			routed.mode,
			routed.requireApproval,
			routed.proposeJob,
			routed.clarification,
		);
		if (!prepared) return;
		const { commit } = prepared;
		let { answer, choices, generated } = prepared;
		const { operation, listVersion, owner } = prepared;
		await this.locked(async () => {
			await this.store.prune(Date.now());
			if (!this.answerIsCurrent(snapshot, job.followupId) || this.suggestionBlocked(routed)) return;
			this.quickReplies.clearConversation(owner);
			if (job.followupId) this.closeQuestion(job.followupId);
			let proposalButtons: QuickReply[] | undefined;

			const outcome = await this.applyOperation(
				operation,
				{
					job,
					owner,
					listVersion,
					thread: routed.thread,
					latestText: routed.snapshot.messages.at(-1)?.text ?? "",
				},
				choices,
				commit,
			).catch(() => {
				log.failure("conversation_commit_failed");
				return {
					text: `操作結果を確認できませんでした。一覧を確認してから再度お試しください。（確認コード ${log.reference}）`,
					choices: [],
					buttons: undefined,
					failed: true,
				};
			});

			if (outcome) {
				answer = outcome.text;
				choices = outcome.choices;
				proposalButtons = outcome.buttons;
				generated = !("failed" in outcome);
			}
			if (!answer) return;
			const text = Array.from(answer).slice(0, 2000).join("");
			// Serialize the final check, delivery, and recording against deletion.
			const speaker = snapshot.messages.at(-1)?.speaker;
			const buttons = this.conversationButtons(
				choices,
				speaker,
				planner.storedAnswer(text),
				`answer:${job.eventId}`,
			);
			await sender.reply(job.replyToken, text, proposalButtons ?? buttons);
			this.recordSuggestion(routed, proposalButtons);
			const questionId = this.trackQuestion(
				owner,
				planner.storedAnswer(text),
				generated,
				proposalButtons,
				operation,
				choices,
			);
			const id = `answer:${job.eventId}`;
			const proposal = routed.requireApproval && Boolean(questionId ?? proposalButtons);
			this.quickReplies.link(proposalButtons ?? buttons, id);
			await this.store
				.appendAssistant(
					id,
					planner.storedAnswer(text),
					Date.now(),
					sentId,
					routed.thread,
					questionId,
					proposal,
				)
				.catch(() => {
					log.failure("conversation_record_failed");
					throw new Error("Answer recording failed");
				});
		});
	}

	private closeQuestion(id: string) {
		const pending = this.questions.get(id, Date.now());
		if (!pending) return;
		this.questions.remove(pending.owner);
		this.quickReplies.clearConversation(pending.owner);
	}
	private answerIsCurrent(snapshot: ConversationSnapshot, followupId?: string) {
		const meta = this.store.meta();
		if (meta.epoch !== snapshot.epoch || meta.revision !== snapshot.revision) return false;
		return !followupId || Boolean(this.questions.get(followupId, Date.now()));
	}
	private async classifyFollowup(
		job: GenerationJob,
		snapshot: ConversationSnapshot,
		log: typeof diagnostics,
	) {
		if (!job.followupId) return true;
		const message = snapshot.messages.at(-1);
		const followup = this.questions.get(job.followupId, Date.now());
		const latest = message?.text ?? "";
		if (!followup) return false;
		if (job.quotedMessageId) return true;
		return isQuestionReply(
			followup.text,
			latest,
			this.generator(10_000, [], log),
			JSON.stringify(
				snapshot.messages
					.slice(0, -1)
					.filter((m) => m.occurredAt >= followup.created)
					.slice(-6)
					.map((m) => ({ role: m.role, speaker: m.speaker, text: m.text.slice(0, 500) })),
			),
		);
	}
	private async answerPhotoQuestion(
		job: GenerationJob,
		snapshot: ConversationSnapshot,
		id: string,
	) {
		const latest = snapshot.messages.at(-1);
		if (!latest || !this.photos.has(id, Date.now())) return;
		const text = await analyzePhoto(
			id,
			createLineImageReader(this.env.LINE_CHANNEL_ACCESS_TOKEN ?? ""),
			this.generator(),
			latest.text,
		);
		await this.locked(async () => {
			if (!this.answerIsCurrent(snapshot) || !this.photos.has(id, Date.now())) return;
			await this.sendPhotoAnswer(job, id, text);
		});
	}
	private async sendPhotoAnswer(job: GenerationJob, id: string, text: string) {
		await createLineAnswerSender(
			this.env.LINE_CHANNEL_ACCESS_TOKEN ?? "",
			job,
			fetch,
			diagnostics,
			Date.now,
			async (sent) => this.photos.linkAnswer(sent, id),
		).reply(job.replyToken, text);
	}
	private async answerPhoto(job: GenerationJob) {
		const id = job.imageId;
		if (!id || job.groupId !== this.env.LINE_ALLOWED_GROUP_ID?.trim()) return;
		const allowed = await this.locked(async () => this.photos.valid(job.eventId, id, Date.now()));
		if (!allowed) return;
		const text = await analyzePhoto(
			id,
			createLineImageReader(this.env.LINE_CHANNEL_ACCESS_TOKEN ?? ""),
			this.generator(),
		);
		await this.locked(async () => {
			if (!this.photos.valid(job.eventId, id, Date.now())) return;
			await this.sendPhotoAnswer(job, id, text);
			this.photos.finish(job.eventId);
		});
	}
	private async flushMemoryDeletions(group: string) {
		const pending = this.store.pendingMemoryDeletions();
		if (!pending.length) return;
		this.quickReplies.clear();
		this.questions.clear();
		this.photos.clear();
		if (!this.env.DB) return;
		const repo = createLongTermMemory(this.env.DB);
		if (pending.includes("profiles:*")) await createFamilyProfiles(this.env.DB).clear(group);
		if (pending.includes("*")) await repo.clear(group);
		else {
			await repo.removeSources(
				group,
				pending.map((id) => id.replace(/^topic:/, "")),
			);
			await createFamilyProfiles(this.env.DB).removeSources(group, pending);
		}
		for (const id of pending) this.store.finishMemoryDeletion(id);
	}
	async runResearch(id: string, version: number) {
		await runResearch(
			{
				store: this.store,
				replies: this.quickReplies,
				env: this.env,
				locked: (fn) => this.locked(fn),
				generator: (tools) => this.generator(60000, tools),
				reserve: () => reserveSearch(this.ctx.storage.sql, Date.now()),
			},
			id,
			version,
		);
	}
	async research(input: import("../application/ports/research").ResearchCommand) {
		const env = this.env;
		const command = await researchKey(input);
		if (!env.LINE_ALLOWED_GROUP_ID?.trim() || !familyMode(env.MCP_MODE))
			throw new Error("Unavailable");
		if (
			(command.type === "create_agent_job" || command.type === "cancel_agent_job") &&
			env.MCP_ALLOW_WRITE !== "true"
		)
			throw new Error("Read only");
		if (
			command.type === "create_agent_job" &&
			(((!command.plan.steps || command.plan.steps.some((s) => s.kind === "search")) &&
				!env.TAVILY_API_KEY?.trim()) ||
				!env.LINE_CHANNEL_ACCESS_TOKEN ||
				!env.AI ||
				!env.AI_GATEWAY_ID ||
				!env.JOBS_QUEUE)
		)
			throw new Error("Missing research configuration");
		return this.locked(async () =>
			this.ctx.storage.transactionSync(() =>
				JSON.stringify(manageResearch(this.store.threads, command, Date.now())),
			),
		);
	}
	async webJobs(query: import("../application/ports/library").LibraryQuery) {
		return this.locked(async () => this.store.threads.jobs.library.jobs(query));
	}
	async webTopics(query: import("../application/ports/library").TopicQuery) {
		return this.locked(() => this.store.webTopics(query, Date.now()));
	}
	async webSpaces(query: import("../application/ports/library").LibraryQuery) {
		return this.locked(async () => this.store.threads.jobs.library.spaces(query));
	}
	async researchOverview(document?: string, version?: number) {
		return this.locked(async () => {
			const jobs = this.store.threads.jobs;
			if (document)
				return jobs.library.report({ document, page: 1, ...(version ? { version } : {}) }).jobs;
			return jobs
				.list(undefined, document)
				.map((job) => researchOverview(job, jobs.history(job.id), jobs.documents.get(job.id)));
		});
	}
	async scheduleResearch(now: number) {
		const group = this.env.LINE_ALLOWED_GROUP_ID?.trim();
		if (!group || !this.env.JOBS_QUEUE) return;
		const jobs = await this.locked(async () => {
			const repo = this.store.threads.jobs;
			try {
				const progress = repo.reports.migrate();
				if (progress) reportMigration(progress);
			} catch {
				diagnostics.failure("report_migration_failed");
			}
			return repo.due(now);
		});
		if (jobs.length)
			await this.env.JOBS_QUEUE.sendBatch(
				jobs.map((job) => ({ body: { type: "research", groupId: group, ...job } })),
			);
	}
	async scheduleMemory(now: number) {
		const group = this.env.LINE_ALLOWED_GROUP_ID?.trim();
		if (!group || !this.env.DB || !this.env.JOBS_QUEUE) return;
		await this.locked(async () => {
			await this.store.prune(now);
			await this.flushMemoryDeletions(group);
			await createLongTermMemory(this.env.DB as D1Database).list(group, now);
			const token = this.store.claimMemory(now);
			if (!token) return;
			try {
				await this.env.JOBS_QUEUE?.send({
					type: "memory",
					groupId: group,
					token,
				} satisfies MemoryJob);
			} catch (error) {
				this.store.releaseMemory(token);
				throw error;
			}
		});
	}
	async organize(token: string) {
		if (this.organizing) return;
		this.organizing = true;
		try {
			await this.organizeOnce(token);
		} finally {
			this.organizing = false;
		}
	}
	private async organizeOnce(token: string) {
		const group = this.env.LINE_ALLOWED_GROUP_ID?.trim();
		if (!group || !this.env.DB) return;
		const repo = createLongTermMemory(this.env.DB);
		const batch = await this.locked(async () => {
			await this.flushMemoryDeletions(group);
			return this.store.memoryBatch(token, Date.now());
		});
		if (!batch) return;
		// Do not hold the conversation lock while waiting for the LLM.
		const existing = await repo.list(group, Date.now());
		const profileRepo = createFamilyProfiles(this.env.DB);
		const profiles = await profileRepo.list(group);
		const result = await organizeMemory(
			batch,
			relevantMemories(existing, batch.messages.map((m) => m.text).join("\n")),
			this.generator(60_000),
			Date.now(),
			profiles,
		);
		await this.locked(async () => {
			await this.store.prune(Date.now());
			if (!this.store.memoryLeaseValid(token, Date.now())) return;
			await this.flushMemoryDeletions(group);
			await repo.apply(group, result.updates, result.retire, Date.now());
			for (const p of result.profiles) await profileRepo.propose(group, p);
			await this.store.completeMemory(batch, result.summary, result.topic);
			this.store.releaseMemory(token);
		});
	}

	async recordSent(id: string, text: string) {
		await this.locked(async () => {
			await this.store.appendAssistant(`push:${id}`, text, Date.now(), id);
		});
	}
	async schedule(command: ScheduleCommand): Promise<string> {
		const { DB: db, MCP_LINE_USER_ID: actor = "" } = this.env;
		const group = this.env.LINE_ALLOWED_GROUP_ID?.trim();
		if (!db || !group || !familyMode(this.env.MCP_MODE)) throw new Error("Schedules unavailable");
		if ("key" in command && this.env.MCP_ALLOW_WRITE !== "true") throw new Error("Read only");
		return this.locked(() =>
			manageSchedule(
				{
					group,
					actor: /^U[0-9a-f]{32}$/.test(actor) ? actor : "",
					...scheduleRepositories(db),
					now: Date.now(),
				},
				command,
			),
		);
	}
	async deliver(job: ReminderJob) {
		const group = this.env.LINE_ALLOWED_GROUP_ID?.trim();
		if (!group || job.groupId !== group) return;
		if (!this.env.DB || !this.env.LINE_CHANNEL_ACCESS_TOKEN)
			throw new Error("Missing reminder configuration");
		const repo = createReminderRepository(this.env.DB);
		const sender = createLinePushSender(
			this.env.LINE_CHANNEL_ACCESS_TOKEN,
			fetch,
			diagnostics,
			async (id, text) => {
				await this.store.appendAssistant(`push:${id}`, text, Date.now(), id);
			},
		);
		await this.locked(() => deliverReminder(repo, sender, job, group, Date.now()));
	}
	async deliverTasks() {
		const group = this.env.LINE_ALLOWED_GROUP_ID?.trim();
		if (!group || !this.env.DB || !this.env.LINE_CHANNEL_ACCESS_TOKEN)
			throw new Error("Missing task configuration");
		const db = this.env.DB;
		if (!(await familyTasksReady(db))) return;
		await this.locked(async () => {
			const now = Date.now();
			await deliverTasks(
				createFamilyTasks(db),
				createLinePushSender(
					this.env.LINE_CHANNEL_ACCESS_TOKEN ?? "",
					fetch,
					diagnostics,
					async (id, text, buttons) => {
						this.quickReplies.link(buttons, `push:${id}`);
						await this.store.appendAssistant(`push:${id}`, text, Date.now(), id);
					},
				),
				group,
				now,
				(task) => {
					const firstPerOwner = task.members
						.map((m) => ({
							member: m,
							occurrence: task.occurrences.find(
								(o) => o.speaker === m.speaker && o.doneAt === null && o.dueAt <= now,
							),
						}))
						.filter((x) => x.occurrence);
					// Each owner gets a separate batch; completing one must not consume another person's button.
					return firstPerOwner.flatMap(({ member, occurrence }) =>
						occurrence
							? this.quickReplies.issue(
									[
										{
											label: `${member.name.slice(0, 12)}さん完了`,
											choice: {
												kind: "task_complete",
												taskId: task.id,
												occurrenceId: occurrence.id,
												owner: member.speaker,
											},
										},
									],
									member.speaker,
									now,
									23 * 3600000,
								)
							: [],
					);
				},
			);
		});
	}

	private immediateHistory(request: string, answer: string) {
		// Avoid copying another topic or a deletable inventory into a new summary.
		if (
			/^(?:スペース|資料)(?:作成|保存|一覧|詳細|削除)/.test(request.trim()) ||
			request === "保存先を選ぶ" ||
			request === "保存先を変える" ||
			request === "次の候補" ||
			request === "最初の候補"
		)
			return "資料の管理操作を案内しました。";
		if (/^(?:話題|スレッド)(?:一覧|詳細|削除)/.test(request.trim()))
			return "話題の情報を表示しました。";
		if (memoryCommand(request)?.type === "list") return "記憶一覧を表示しました。";
		if (parseProfileCommand(request)?.type === "list") return "プロフィール一覧を表示しました。";
		return answer;
	}
	private immediateSender(message: IncomingText): ReplySender {
		let lineId: string | undefined;
		const sender = createLineReplySender(
			this.env.LINE_CHANNEL_ACCESS_TOKEN ?? "",
			fetch,
			diagnostics,
			async (id) => {
				lineId = id;
			},
		);
		return {
			reply: async (token, text, buttons) => {
				const request = await this.recordImmediateRequest(message);
				await sender.reply(token, text, buttons);
				if (!request || this.store.meta().revision !== request.revision) return;
				const id = `answer:${message.eventId}`;
				this.quickReplies.link(buttons, id);
				await this.store.appendAssistant(
					id,
					this.immediateHistory(message.text, text),
					Math.max(Date.now(), request.at + 1),
					lineId,
					request.thread,
				);
			},
		};
	}
	private async recordImmediateRequest(message: IncomingText) {
		const { messageId, eventId, occurredAt } = message;
		if (!messageId || !eventId || occurredAt === undefined || message.unsend) return;
		const text = /^改善承認(?:\s|$)/.test(message.text.trim()) ? "承認してPR作成" : message.text;
		if (!text) return;
		const ref = await this.store.append(
			{
				id: messageId,
				role: "user",
				speaker: message.speaker ?? "unknown",
				text,
				occurredAt,
				day: new Date(occurredAt + 9 * 3600000).toISOString().slice(0, 10),
			},
			eventId,
			Date.now(),
		);
		if (!ref) return;
		const thread =
			this.store.threads.anchor(messageId) ??
			this.store.threads.anchor(message.quotedMessageId) ??
			crypto.randomUUID();
		this.store.threads.link(messageId, thread);
		return { thread, revision: this.store.meta().revision, at: occurredAt };
	}
	private conversationButtons(
		choices: string[],
		speaker: string | undefined,
		text: string,
		anchor?: string,
	) {
		return choices.length && speaker && speaker !== "unknown"
			? this.quickReplies.issue(
					choices.map((label) => ({
						label,
						choice:
							anchor && text === addressQuestion && label === "いいえ"
								? { kind: "dismiss" as const, anchor }
								: {
										kind: "conversation" as const,
										...(anchor ? { anchor } : {}),
										text: label,
										question: text.replace(/https?:\/\/[^\s]+/g, "").slice(0, 1000),
									},
					})),
					speaker,
					Date.now(),
				)
			: undefined;
	}

	private trackQuestion(
		owner: string,
		text: string,
		generated: boolean,
		proposalButtons: QuickReply[] | undefined,
		operation: ConversationOperation | undefined,
		choices: string[],
	) {
		this.questions.remove(owner);
		if (
			generated &&
			!proposalButtons &&
			owner !== "unknown" &&
			(operation?.action === "clarify" ||
				choices.length ||
				/[？?]|教えて(?:ください|もらえ|ね)|選んでください/.test(
					text.replace(/https?:\/\/[^\s]+/g, ""),
				))
		)
			return this.questions.set(owner, text, Date.now());
	}

	private confirmResearch(thread: string, choice: Extract<ReplyChoice, { kind: "research" }>) {
		const { request, destination, filed } = choice;
		const jobs = this.store.threads.jobs;
		if ("plan" in request) {
			if (request.plan.update && jobs.spaces.existing(request.plan.update.key)?.id !== filed)
				return "保存先が変わりました。確認し直してください。";
			if (request.retry)
				return jobs.retryRevision(thread, request.source, request.retry, request.plan, Date.now());
			return jobs.create(thread, request.source, request.plan, Date.now(), destination);
		}
		return jobs.cancel(request.cancel, request.version)
			? "調査を停止しました。"
			: "状態が変わりました。もう一度確認してください。";
	}
	private planText(plan: import("../domain/jobs/research").ResearchPlan, thread: string) {
		if (!validPlan(plan, Date.now())) return "";
		const target = plan.update && this.store.threads.jobs.documents.target(thread, plan.update);
		if (plan.update && !target) return "";
		// Bind the approval to this exact parent even if a deleted revision number is reused.
		if (target && plan.update) {
			plan.update.parent = target.job;
			if (target.space) plan.update.space = target.space;
		}
		const title = target ? `「${target.goal}」第${target.revision}版を更新します。\n` : "";
		return `${title}${describePlan(plan)}\nこの内容で進めますか？`;
	}
	private proposeRevision(
		request: RevisionRequest,
		context: OperationContext,
	): OperationOutcome | undefined {
		const { plan } = request;
		if (request.proactive || !(plan.revise || plan.update)) return;
		const link = documentLink(context.latestText, this.env.MCP_RESOURCE);
		const docs = this.store.threads.jobs.documents;
		const quote = context.job.quotedMessageId;
		const key = link === undefined && quote ? docs.quoted(quote) : link;
		if (!plan.revise && key === undefined) return;
		if (key && plan.update?.key === key && docs.target(context.thread, plan.update)) return;
		const term = plan.revise ?? "";
		const unavailable = {
			text: "更新する保存済み資料を特定できませんでした。資料名か、家族用Webの資料リンクと変更内容を教えてください。",
			choices: [],
			buttons: undefined,
		};
		if (key === null || context.owner === "unknown") return unavailable;
		if (!key && !revisionTerm(context.latestText, term, quote)) return unavailable;
		const rows = docs.search(term, key);
		return this.offerRevision(request, rows, context.owner, unavailable);
	}
	private offerRevision(
		request: RevisionRequest,
		rows: import("../application/ports/spaces").RevisionCandidate[],
		owner: string,
		unavailable: OperationOutcome,
	): OperationOutcome {
		const first = rows[0];
		if (!first) return unavailable;
		if (rows.length > 5)
			return {
				...unavailable,
				text: "候補が6件以上あります。資料名をもう少し詳しく指定するか、資料リンクを送ってください。",
			};
		const menu =
			rows.length === 1 ? revisionApproval(request, first) : revisionChoices(request, rows);
		return {
			text: menu.text,
			choices: [],
			buttons: this.quickReplies.issue(menu.options, owner, Date.now()),
		};
	}
	private proposeResearch(
		request: import("../application/ports/quick-reply").ResearchAction,
		context: OperationContext,
	) {
		if (
			"plan" in request &&
			(request.plan.steps?.some((step) => step.kind === "search") ||
				(!request.plan.steps && request.plan.revise)) &&
			!this.env.TAVILY_API_KEY?.trim()
		)
			return { text: "外部検索の設定が必要です。", buttons: undefined, choices: [] };
		const revision = "plan" in request && this.proposeRevision(request, context);
		if (revision) return revision;
		const existing =
			"plan" in request && request.plan.update
				? this.store.threads.jobs.spaces.existing(request.plan.update.key)
				: undefined;
		const target =
			"cancel" in request
				? this.store.threads.jobs
						.list(context.thread)
						.find(
							(j) =>
								j.id === request.cancel &&
								j.version === request.version &&
								["scheduled", "running", "waiting"].includes(j.status),
						)
				: undefined;
		const text =
			"plan" in request
				? this.planText(request.plan, context.thread)
				: target
					? `「${target.goal}」の調査を停止しますか？`
					: "";
		if (!text || context.owner === "unknown")
			return {
				text: "対象の調査や開始日時を確認して、もう一度お知らせください。",
				choices: [],
				buttons: undefined,
			};
		const menu = researchMenu(this.store.threads.jobs.spaces, request, text, existing);
		return {
			text: menu.text,
			choices: [],
			buttons: this.quickReplies.issue(menu.options, context.owner, Date.now()),
		};
	}
	private async applyOperation(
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

	private suggestionBlocked(route: { proposeJob: boolean; thread: string }) {
		return route.proposeJob && !this.store.threads.jobs.canSuggest(route.thread, Date.now());
	}
	private recordSuggestion(route: { proposeJob: boolean; thread: string }, buttons?: QuickReply[]) {
		if (route.proposeJob && buttons) this.store.threads.jobs.suggested(route.thread, Date.now());
	}
	private suggestionLimited(mode: string) {
		if (mode !== "suggest") return false;
		const now = Date.now();
		if (now - this.store.participation().last_suggestion < 30 * 60000) return true;
		this.store.markSuggestion(now);
		return false;
	}
	private followupCandidate(message: IncomingText, now: number) {
		if (message.quotedMessageId) {
			const id = this.store.threads.questionFor(message.quotedMessageId);
			return id ? this.questions.get(id, now) : undefined;
		}
		return !message.unsend &&
			!message.mentioned &&
			!message.postback &&
			!explicitReminderRequest(message.text) &&
			message.speaker &&
			message.speaker !== "unknown" &&
			message.text.length <= 2000
			? this.questions.candidate(message.occurredAt ?? 0, now)
			: undefined;
	}

	private routingCandidate(message: IncomingText) {
		return (
			!message.quotedMessageId &&
			!/^(?:ping|グループid)$/i.test(message.text.trim()) &&
			Boolean(message.text.trim())
		);
	}
	private namedMessage(message: IncomingText): IncomingText {
		if (message.mentioned || message.quotedMessageId || message.unsend || message.postback)
			return message;
		return isAssistantCall(message.text) ? { ...message, mentioned: true } : message;
	}
	private prepareIncoming(raw: IncomingText, now: number): IncomingText {
		const message = this.namedMessage(raw);
		const replyToBot =
			!!message.quotedMessageId &&
			(this.store.outgoing(message.quotedMessageId, now) !== undefined ||
				!!this.photos.quoted(message.quotedMessageId, now));
		const followup = this.followupCandidate(message, now);
		const bareLink = !message.unsend && !message.quotedMessageId && isBareUrl(message.text);
		const passive =
			!followup &&
			!bareLink &&
			!message.unsend &&
			!message.mentioned &&
			!replyToBot &&
			message.text.length <= 2000 &&
			this.routingCandidate(message);
		return {
			...message,
			mentioned: message.mentioned || replyToBot || bareLink,
			...(followup && !bareLink ? { followupId: followup.id } : {}),
			...(passive ? { passive: true } : {}),
		};
	}

	private async forgetFact(
		repo: LongTermMemory,
		group: string,
		id: string,
		now: number,
	): Promise<string> {
		const fact = (await repo.list(group, now)).find((f) => f.id === id);
		if (!fact) return "その記憶は見つかりません。記憶一覧でIDを確認してください。";
		await this.forgetSources(group, fact.sourceIds, now);
		return "記憶と根拠の発言、派生する要約・回答を削除しました。同じ発言を根拠にした他の記憶も削除されます。";
	}

	private async handleMemoryCommand(
		incoming: IncomingText,
		group: string,
		now: number,
		sender: ReplySender,
	): Promise<boolean> {
		if (
			!incoming.mentioned ||
			incoming.unsend ||
			!this.env.DB ||
			!incoming.eventId ||
			!incoming.messageId ||
			incoming.occurredAt === undefined
		)
			return false;
		const command = memoryCommand(incoming.text);
		if (!command) return false;
		const repo = createLongTermMemory(this.env.DB);
		let response: string | null;
		switch (command.type) {
			case "list":
				response = memoryInventory(await repo.list(group, now), command.page);
				break;
			case "schedules":
				response = scheduleInventory(
					await createReminderRepository(this.env.DB).list(group),
					await createGarbageScheduleStore(this.env.DB).load(),
					command.page,
					now,
				);
				break;
			case "clear":
				await this.store.reset(incoming.eventId, incoming.occurredAt, now);
				await this.flushMemoryDeletions(group);
				response =
					"会話履歴・要約・長期記憶・スペース・資料を削除しました。登録した通知・共有リスト・家族プロフィールは残っています。";
				break;
			case "forget":
				response = await this.forgetFact(repo, group, command.id, now);
				break;
			case "remember":
				response = await rememberText(
					this.store,
					{
						...incoming,
						eventId: incoming.eventId,
						messageId: incoming.messageId,
						occurredAt: incoming.occurredAt,
					},
					command.text,
					group,
					now,
					repo,
				);
				break;
		}
		if (response !== null) await sender.reply(incoming.replyToken, response);
		return true;
	}

	private async forgetSources(group: string, ids: string[], now: number) {
		for (const id of ids) await this.store.forget(id, now, true);
		await this.flushMemoryDeletions(group);
	}

	private async handleProfileCommand(
		incoming: IncomingText,
		group: string,
		now: number,
		sender: ReplySender,
	): Promise<boolean> {
		if (
			!incoming.mentioned ||
			incoming.unsend ||
			!this.env.DB ||
			!incoming.eventId ||
			incoming.occurredAt === undefined
		)
			return false;
		const command = parseProfileCommand(incoming.text);
		if (!command) return false;
		const eventId = incoming.eventId;
		const occurredAt = incoming.occurredAt;
		const response = await manageProfile(
			command,
			{
				group,
				speaker: incoming.speaker,
				messageId: incoming.messageId,
				occurredAt,
			},
			createFamilyProfiles(this.env.DB),
			{
				clear: async () => {
					this.store.requestProfileClear();
					await this.store.reset(eventId, occurredAt, now);
					await this.flushMemoryDeletions(group);
				},
				forget: (ids) => this.forgetSources(group, ids, now),
			},
		);
		await sender.reply(incoming.replyToken, response);
		return true;
	}

	async alarm() {
		this.questions.prune(Date.now());
		this.quickReplies.prune(Date.now());
		this.photos.prune(Date.now());
		await this.locked(() => this.store.prune(Date.now()));
		await this.ctx.storage.setAlarm(Date.now() + 3600000);
	}
}

function isResearchChoice(
	choice: ReplyChoice,
): choice is Extract<ReplyChoice, { kind: "research" | "space" | "destinations" | "revision" }> {
	return (
		choice.kind === "revision" ||
		choice.kind === "research" ||
		choice.kind === "space" ||
		choice.kind === "destinations"
	);
}

function isConfirmation(
	choice: ReplyChoice,
): choice is Extract<ReplyChoice, { kind: "change" | "erase" | "dismiss" }> {
	return choice.kind === "change" || choice.kind === "erase" || choice.kind === "dismiss";
}

async function researchKey(input: import("../application/ports/research").ResearchCommand) {
	if (input.type !== "create_agent_job") return input;
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input.key));
	return {
		...input,
		key: Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join(""),
	};
}
