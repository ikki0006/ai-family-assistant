import { DurableObject } from "cloudflare:workers";
import { Lifecycle } from "agents/lifecycle";
import { Sessions } from "agents/sessions";
import type { ConversationOperation } from "../application/agent/run-agent";
import { confirmOptions, eraseRequest } from "../application/conversation/confirmation";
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
import { type ResearchChoice, resolveResearchChoice } from "../application/jobs/approve-research";
import { manageResearch } from "../application/jobs/manage-research";
import { resolveSpaceChoice, spaceCommand } from "../application/jobs/spaces";
import { manageLists } from "../application/lists/manage-lists";
import { memoryCommand } from "../application/memory/memory-commands";
import { mayRequestReminder } from "../application/memory/review-requests";
import { analyzePhoto } from "../application/photos/analyze-photo";
import { type GenerationJob, generationInWindow } from "../application/ports/generation-queue";
import type { ReplyChoice } from "../application/ports/quick-reply";
import type { QuickReply } from "../application/ports/quick-reply";
import type { ReadTool } from "../application/ports/read-tools";
import type { ReminderJob } from "../application/ports/reminder-repository";
import type { ReplySender } from "../application/ports/reply-sender";
import type { ScheduleCommand } from "../application/ports/schedule-command";
import { parseProfileCommand } from "../application/profiles/manage-profile";
import { isAssistantCall } from "../application/prompts/identity";
import { executeSchedule, manageSchedule } from "../application/schedules/manage-schedule";
import { manageTasks } from "../application/tasks/manage-tasks";
import { threadCommand } from "../application/threads/manage-threads";
import { scheduleHelp } from "../application/tools/registry";
import { reactions } from "../domain/proactive/schedule";
import { providers } from "../infrastructure/google-calendar/oauth";
import { FamilyDeliveries } from "../infrastructure/memory/delivery-log";
import { allowParticipation, inlineSlot, runBriefings, scheduleBriefings } from "./briefings";
import { calendarChanges } from "./calendar-changes";
import { ConversationMemory } from "./conversation-memory";
import { FamilyNotifications } from "./family-notifications";
import { LineOperations } from "./line-operations";
import { receiveLinkCode } from "./profile-links";

import { createGeminiTextGenerator } from "../infrastructure/ai/gemini-text-generator";
import { createImprovementDispatcher } from "../infrastructure/github/improvement-dispatcher";
import { createLineAnswerSender } from "../infrastructure/line/answer-sender";
import { createLineImageReader } from "../infrastructure/line/image-content";
import { createLineReplySender } from "../infrastructure/line/reply-sender";
import { PendingQuestions } from "../infrastructure/memory/pending-questions";
import { PhotoReferences } from "../infrastructure/memory/photo-references";
import { QuickReplies } from "../infrastructure/memory/quick-replies";
import { SessionConversationStore } from "../infrastructure/memory/session-conversation-store";
import { conversationLog, diagnostics } from "../infrastructure/observability/diagnostics";
import { createFamilyLists } from "../infrastructure/persistence/d1/family-lists";
import { createFamilyTasks, familyTasksReady } from "../infrastructure/persistence/d1/family-tasks";
import { createGenerationClaims } from "../infrastructure/persistence/d1/generation-claims";
import { createImprovementRepository } from "../infrastructure/persistence/d1/improvement-repository";
import { createGenerationQueue } from "../infrastructure/queue/generation-queue";
import { reserveSearch } from "../infrastructure/search/search-quota";
import { ConversationPlanner } from "./conversation-planner";
import type { Bindings } from "./create-app";
import { scheduleRepositories } from "./plan-tool-turn";
import { routeThread } from "./route-thread";
import { runResearch } from "./run-research";
import { pendingChoices } from "./workflow";

export class FamilyConversationAgent extends DurableObject<Bindings> {
	readonly sessions = new Sessions();
	readonly lifecycle = Lifecycle.install(this).use(this.sessions);
	private readonly store = new SessionConversationStore(this.ctx.storage.sql, this.sessions);
	private readonly quickReplies = new QuickReplies(this.ctx.storage.sql);
	private readonly deliveries = new FamilyDeliveries(this.ctx.storage.sql);
	private readonly questions = new PendingQuestions(this.ctx.storage.sql);
	private readonly photos = new PhotoReferences(this.ctx.storage.sql);
	private readonly memory = new ConversationMemory(
		() => this.env,
		this.store,
		this.quickReplies,
		this.questions,
		this.photos,
		(fn) => this.locked(fn),
		(timeout) => this.generator(timeout),
	);
	private readonly operations = new LineOperations(() => this.env, this.store, this.quickReplies);
	private readonly notifications = new FamilyNotifications(
		() => this.env,
		this.store,
		this.quickReplies,
		(fn) => this.locked(fn),
	);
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
	async receive(inbound: IncomingText): Promise<void> {
		let message = inbound;
		const group = this.env.LINE_ALLOWED_GROUP_ID?.trim();
		if (!group || message.groupId !== group || message.chatType !== "group") return;
		const code = /^連携\s+([0-9]{6})$/.exec(message.text.trim())?.[1];
		if (code) {
			await this.locked(async () => {
				if (!this.env.DB) return;
				await this.memory.flushMemoryDeletions(group);
				const redacted = { ...message, text: "プロフィールの連携" };
				const request = await this.recordImmediateRequest(redacted);
				if (!request) return;
				const reply = await receiveLinkCode(this.env.DB, group, message, code);
				await this.immediateSender(redacted, request).reply(message.replyToken, reply);
			});
			return;
		}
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
			await this.memory.flushMemoryDeletions(group);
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
						Boolean(this.env.DB && providers(this.env).google),
					),
				);
				return;
			}
			if (await this.handleThreadCommand(message, now, sender)) return;
			if (await this.askBeforeErase(incoming, now, sender)) return;
			if (await this.memory.handleProfileCommand(incoming, group, now, sender)) return;
			if (await this.memory.handleMemoryCommand(incoming, group, now, sender)) return;
			await receiveConversation(this.store, group, respond, sender)(incoming);
			await this.memory.flushMemoryDeletions(group);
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
		if (!(await this.memory.handleProfileCommand(incoming, group, now, sender)))
			await this.memory.handleMemoryCommand(incoming, group, now, sender);
	}
	private async confirmPostback(
		message: IncomingText,
		group: string,
		choice: Extract<ReplyChoice, { kind: "change" | "erase" }>,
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
		await this.memory.flushMemoryDeletions(group);
		return "話題を削除しました。";
	}
	private unavailable(choice: ReplyChoice) {
		return choice.kind === "improvement" && !this.env.DB;
	}
	private async resolvePostback(
		incoming: IncomingText,
		group: string,
	): Promise<IncomingText | null> {
		let message = incoming;
		const choice = await this.locked(async () =>
			this.quickReplies.consume(message.postback ?? "", message.speaker, Date.now()),
		);
		if (!choice || this.unavailable(choice)) {
			message = { ...message, text: "期限切れまたは無効なボタンの選択" };
			await this.immediateSender(message).reply(
				message.replyToken,
				"この選択は期限切れ・処理済み、または別の人への質問です。もう一度話しかけてください。",
			);
			return null;
		}
		if (choice.origin)
			message = { ...message, quotedMessageId: choice.origin, text: choice.label ?? "" };
		if (choice.kind === "briefing") {
			await this.locked(async () => {
				const ok =
					choice.origin &&
					this.store.threads.anchor(choice.origin) &&
					this.deliveries.react(choice.slot, choice.reaction, Date.now());
				const reply = ok && reactions.find((r) => r.value === choice.reaction)?.reply;
				await this.immediateSender(message).reply(
					message.replyToken,
					reply || "この声かけの受付は終了しました。",
				);
			});
			return null;
		}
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
		const menu = this.ctx.storage.transactionSync(() =>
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
								buttons = this.operations.improvementButtons(request);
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
			await this.memory.flushMemoryDeletions(job.groupId);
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
		try {
			await this.respondToText(job, snapshot, log, reference.messageId);
		} finally {
			if (this.env.CF_VERSION_METADATA && mayRequestReminder(snapshot.messages.at(-1)?.text ?? ""))
				this.store.reviews.usage(reference.messageId, this.env.CF_VERSION_METADATA.id, log.usage);
		}
	}
	private async respondToText(
		job: GenerationJob,
		snapshot: ConversationSnapshot,
		log: ReturnType<typeof conversationLog>,
		messageId: string,
	) {
		const quoted = job.quotedMessageId && this.photos.quoted(job.quotedMessageId, Date.now());
		if (quoted) return this.answerPhotoQuestion(job, snapshot, quoted, log);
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
		if (!routed || (await this.suggestionLimited(routed.mode, job.groupId))) return;
		if (routed.photo) return this.answerPhotoQuestion(job, snapshot, routed.photo, log);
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
		const deliverAnswer = async (
			text: string,
			buttons: QuickReply[] | undefined,
			proposalButtons: QuickReply[] | undefined,
		) => {
			const slot = this.reserveSuggestion(routed, proposalButtons);
			if (slot === false) return false;
			this.store.reviews.sending(messageId);
			await sender.reply(job.replyToken, text, proposalButtons ?? buttons);
			if (slot) this.deliveries.sent(slot);
			return true;
		};
		const ready = async () =>
			!this.suggestionBlocked(routed) &&
			!(await this.suggestionLimited(routed.mode, job.groupId)) &&
			planner.sourcesCurrent();
		await this.locked(async () => {
			await this.store.prune(Date.now());
			if (!this.answerIsCurrent(snapshot, job.followupId) || !(await ready())) return;
			this.quickReplies.clearConversation(owner);
			if (job.followupId) this.closeQuestion(job.followupId);
			let proposalButtons: QuickReply[] | undefined;

			const outcome = await this.operations
				.applyOperation(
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
				)
				.catch(() => {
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
			if (!(await deliverAnswer(text, buttons, proposalButtons))) return;
			const questionId = this.trackQuestion(
				owner,
				planner.storedAnswer(text),
				generated,
				proposalButtons,
				operation,
				choices,
			);
			this.store.reviews.accepted(
				messageId,
				Boolean(questionId ?? proposalButtons),
				planner.isPlainAnswer(generated, prepared),
			);
			const id = `answer:${job.eventId}`;
			const proposal = markProposal(
				prepared.reconfirm,
				routed.requireApproval,
				Boolean(questionId ?? proposalButtons),
			);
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
		log: ReturnType<typeof conversationLog>,
	) {
		const latest = snapshot.messages.at(-1);
		if (!latest || !this.photos.has(id, Date.now())) return;
		const text = await analyzePhoto(
			id,
			createLineImageReader(this.env.LINE_CHANNEL_ACCESS_TOKEN ?? ""),
			this.generator(120_000, [], log),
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
		if (!env.LINE_ALLOWED_GROUP_ID?.trim()) throw new Error("Unavailable");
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
	async briefingStats() {
		const now = Date.now();
		return {
			...this.deliveries.stats(now),
			review: this.store.reviews.stats(now),
			secretary: this.store.reviews.secretary(now),
			comparison: this.store.reviews.comparison(now, this.env.CF_VERSION_METADATA?.id),
		};
	}
	async scheduleBriefings(tick: number) {
		await scheduleBriefings(this.env, this.deliveries, tick);
	}
	async runBriefings(tick: number) {
		await runBriefings(
			this.env,
			this.deliveries,
			this.store,
			this.quickReplies,
			(fn) => this.locked(fn),
			tick,
		);
	}
	async scheduleResearch(now: number) {
		const group = this.env.LINE_ALLOWED_GROUP_ID?.trim();
		if (!group || !this.env.JOBS_QUEUE) return;
		const jobs = await this.locked(async () => this.store.threads.jobs.due(now));
		if (jobs.length)
			await this.env.JOBS_QUEUE.sendBatch(
				jobs.map((job) => ({ body: { type: "research", groupId: group, ...job } })),
			);
	}
	async scheduleMemory(now: number) {
		return this.memory.scheduleMemory(now);
	}
	async organize(token: string) {
		return this.memory.organize(token);
	}
	async recordSent(id: string, text: string) {
		await this.locked(async () => {
			await this.store.appendAssistant(`push:${id}`, text, Date.now(), id);
		});
	}
	async schedule(
		command: ScheduleCommand,
	): Promise<import("../application/tools/result").ToolResult> {
		const { DB: db, MCP_LINE_USER_ID: actor = "" } = this.env;
		const group = this.env.LINE_ALLOWED_GROUP_ID?.trim();
		if (!db || !group) throw new Error("Schedules unavailable");
		return this.locked(() =>
			executeSchedule(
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
		return this.notifications.deliver(job);
	}
	async deliverTasks() {
		return this.notifications.deliverTasks();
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
	private immediateSender(
		message: IncomingText,
		recorded?: { thread: string; revision: number; at: number },
	): ReplySender {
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
				const request = recorded ?? (await this.recordImmediateRequest(message));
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
						choice: {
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

	private suggestionBlocked(route: {
		mode: string;
		photo: string | undefined;
		proposeJob: boolean;
		thread: string;
	}) {
		return (
			(route.mode === "suggest" &&
				(!!route.photo ||
					!this.deliveries.topicAllowed(route.thread, Date.now()) ||
					!this.store.threads.jobs.topicAvailable(route.thread, Date.now()))) ||
			(route.proposeJob && !this.store.threads.jobs.canSuggest(route.thread, Date.now()))
		);
	}
	private reserveSuggestion(
		route: { mode: string; proposeJob: boolean; thread: string },
		buttons?: QuickReply[],
	) {
		if (route.mode === "suggest") {
			const now = Date.now();
			const slot = inlineSlot(now);
			if (!this.deliveries.reserve(slot, now, undefined, undefined, { thread: route.thread }))
				return false;
			this.store.markSuggestion(now);
			if (route.proposeJob && buttons) this.store.threads.jobs.suggested(route.thread, now);
			return slot;
		}
	}
	private async suggestionLimited(mode: string, group: string) {
		return mode === "suggest" && !(await allowParticipation(this.env, this.deliveries, group));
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

	async alarm() {
		this.questions.prune(Date.now());
		this.quickReplies.prune(Date.now());
		this.photos.prune(Date.now());
		await this.locked(() => this.store.prune(Date.now()));
		await this.ctx.storage.setAlarm(Date.now() + 3600000);
	}
}

function isResearchChoice(choice: ReplyChoice): choice is ResearchChoice {
	return (
		choice.kind === "revision" ||
		choice.kind === "research" ||
		choice.kind === "space" ||
		choice.kind === "destinations"
	);
}

function isConfirmation(
	choice: ReplyChoice,
): choice is Extract<ReplyChoice, { kind: "change" | "erase" }> {
	return choice.kind === "change" || choice.kind === "erase";
}

async function researchKey(input: import("../application/ports/research").ResearchCommand) {
	if (input.type !== "create_agent_job") return input;
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input.key));
	return {
		...input,
		key: Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join(""),
	};
}

function markProposal(reconfirm: boolean, requireApproval: boolean, question: boolean) {
	return reconfirm || (requireApproval && question);
}
