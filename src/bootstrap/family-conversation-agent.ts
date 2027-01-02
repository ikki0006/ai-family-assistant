import { DurableObject } from "cloudflare:workers";
import { Lifecycle } from "agents/lifecycle";
import { Sessions } from "agents/sessions";
import { confirmOptions, eraseRequest } from "../application/conversation/confirmation";
import type { ConversationSnapshot } from "../application/conversation/conversation";
import { isBareUrl } from "../application/conversation/message-url";
import { receiveConversation } from "../application/conversation/receive-conversation";
import {
	type IncomingText,
	createRespondToMention,
} from "../application/conversation/respond-to-mention";
import { manageResearch } from "../application/jobs/manage-research";
import { spaceCommand } from "../application/jobs/spaces";
import { memoryCommand } from "../application/memory/memory-commands";
import { analyzePhoto } from "../application/photos/analyze-photo";
import { type GenerationJob, generationInWindow } from "../application/ports/generation-queue";
import type { QuickReply } from "../application/ports/quick-reply";
import type { ReadTool } from "../application/ports/read-tools";
import type { ReminderJob } from "../application/ports/reminder-repository";
import type { ReplySender } from "../application/ports/reply-sender";
import type { ScheduleCommand } from "../application/ports/schedule-command";
import { parseProfileCommand } from "../application/profiles/manage-profile";
import { isAssistantCall } from "../application/prompts/identity";
import { executeSchedule } from "../application/schedules/manage-schedule";
import { threadCommand } from "../application/threads/manage-threads";
import { scheduleHelp } from "../application/tools/registry";
import { providers } from "../infrastructure/google-calendar/oauth";
import { FamilyDeliveries } from "../infrastructure/memory/delivery-log";
import { trackFailure } from "./briefings";
import { allowParticipation, inlineSlot, runBriefings, scheduleBriefings } from "./briefings";
import { ConversationMemory } from "./conversation-memory";
import { hidePrivateLinks } from "./document-link";
import { FamilyNotifications } from "./family-notifications";
import { LineFinance } from "./line-finance";
import { LineOperations } from "./line-operations";
import { LinePostbacks } from "./line-postbacks";
import { receiveLinkCode } from "./profile-links";

import { createGeminiTextGenerator } from "../infrastructure/ai/gemini-text-generator";
import { createLineAnswerSender } from "../infrastructure/line/answer-sender";
import { createLineImageReader } from "../infrastructure/line/image-content";
import { createLineReplySender } from "../infrastructure/line/reply-sender";
import { PendingQuestions } from "../infrastructure/memory/pending-questions";
import { PhotoReferences } from "../infrastructure/memory/photo-references";
import { QuickReplies } from "../infrastructure/memory/quick-replies";
import { SessionConversationStore } from "../infrastructure/memory/session-conversation-store";
import {
	conversationLog,
	diagnostics,
	finishTrace,
} from "../infrastructure/observability/diagnostics";
import { createGenerationClaims } from "../infrastructure/persistence/d1/generation-claims";
import { createGenerationQueue } from "../infrastructure/queue/generation-queue";
import { reserveSearch } from "../infrastructure/search/search-quota";
import { ConversationPlanner, preparedTurn } from "./conversation-planner";
import type { Bindings } from "./create-app";
import { scheduleRepositories } from "./plan-tool-turn";
import { type Routed, routeThread } from "./route-thread";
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

	private readonly finance = new LineFinance(
		this.store.finance,
		() => this.env,
		this.ctx.storage,
		this.quickReplies,
		(fn) => this.locked(fn),
	);
	private readonly operations = new LineOperations(
		() => this.env,
		this.store,
		this.quickReplies,
		this.finance,
	);
	private readonly postbacks = new LinePostbacks(
		() => this.env,
		this.store,
		this.quickReplies,
		this.deliveries,
		this.memory,
		this.ctx.storage,
		(fn) => this.locked(fn),
		(message, choice) => this.finance.choose(message, choice),
		(message) => this.immediateSender(message),
	);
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
		if (await this.finance.receive(message, group)) return;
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
			const resolved = await this.postbacks.resolve(message, group);
			if (!resolved) return;
			message = resolved;
		}
		if (message.mentioned && !message.unsend && /^改善承認(?:\s|$)/.test(message.text.trim())) {
			await this.ctx.storage.setAlarm(Date.now() + 3600000);
			const { text, buttons } = await this.operations.approveImprovement(message, group);
			await this.immediateSender(message).reply(message.replyToken, text, buttons);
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
			if (await this.askBeforeErase(incoming, group, now, sender)) return;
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
				...(message.speaker ? { photoOwner: message.speaker } : {}),
				text: "",
				replyToken: message.replyToken,
				receivedAt: now,
			});
		});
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
	private async askBeforeErase(
		incoming: IncomingText,
		group: string,
		now: number,
		sender: ReplySender,
	) {
		if (!incoming.mentioned || incoming.unsend) return false;
		const request = eraseRequest(incoming.text);
		if (!request) return false;
		if (!incoming.speaker || incoming.speaker === "unknown") {
			await sender.reply(incoming.replyToken, "発言者を確認できないため削除できません。");
			return true;
		}
		const command = memoryCommand(incoming.text);
		const memory =
			command?.type === "forget"
				? await this.memory.removal(incoming, group, command.id, now)
				: undefined;
		if (command?.type === "forget" && !memory) {
			await sender.reply(
				incoming.replyToken,
				"その記憶は見つかりません。記憶一覧でIDを確認してください。",
			);
			return true;
		}
		const buttons = this.quickReplies.issue(
			confirmOptions("削除する", (approve) => ({
				kind: "erase",
				stamp: this.store.threads.jobs.spaces.stamp(),
				text: incoming.text.trim(),
				personal: memory?.personal ?? request.personal,
				...(memory ? { memory } : {}),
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
	// Dedicated RPC so a previous Worker cannot silently ignore the new claim protocol.
	async answerQueuedText(job: GenerationJob): Promise<void> {
		if (job.imageId || !job.memory || !generationInWindow(job.receivedAt, Date.now())) return;
		return this.answerText(job, true);
	}
	async answer(job: GenerationJob): Promise<void> {
		if (job.attachment) return this.finance.read(job, job.attachment);
		if (job.imageId) {
			await this.answerPhoto(job);
			return;
		}
		return this.answerText(job, false);
	}
	private async answerText(job: GenerationJob, queued: boolean) {
		if (job.groupId !== this.env.LINE_ALLOWED_GROUP_ID?.trim() || !job.memory) return;
		const reference = job.memory;
		const log = conversationLog(job.receivedAt);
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
		} catch (error) {
			log.trace.stop = "failure";
			log.trace.failure ??= log.sending ? "delivery" : "answer";
			if (log.sending) throw error;
			log.failure("conversation_answer_failed");
			await this.locked(async () => {
				if (!this.answerIsCurrent(snapshot, job.followupId)) return;
				const sender = createLineAnswerSender(
					this.env.LINE_CHANNEL_ACCESS_TOKEN ?? "",
					job,
					fetch,
					log,
				);
				log.beginDelivery();
				await sender.reply(job.replyToken, log.notice());
				log.trace.delivery = "accepted";
			});
		} finally {
			this.store.reviews.trace(reference.messageId, log.trace);
			if (this.env.CF_VERSION_METADATA)
				this.store.reviews.usage(reference.messageId, this.env.CF_VERSION_METADATA.id, log.usage);
		}
	}
	private prepareReply(planner: ConversationPlanner, routed: Routed) {
		const { declineButton } = routed;
		const speakerId = routed.snapshot.messages.at(-1)?.speaker ?? "unknown";
		return declineButton
			? preparedTurn(
					{ commit: async () => this.postbacks.decline(declineButton, speakerId) },
					speakerId,
				)
			: planner.prepareAnswer(routed.job, routed);
	}
	private async respondToText(
		incoming: GenerationJob,
		snapshot: ConversationSnapshot,
		log: ReturnType<typeof conversationLog>,
		messageId: string,
	) {
		const quoted =
			incoming.quotedMessageId && this.photos.quoted(incoming.quotedMessageId, Date.now());
		if (quoted) return this.answerPhotoQuestion(incoming, snapshot, quoted, log);
		const question = incoming.followupId
			? this.questions.get(incoming.followupId, Date.now())
			: undefined;
		if (incoming.followupId && !question) return;
		const routed = await routeThread(
			this.env,
			this.store,
			incoming,
			snapshot,
			(fn) => this.locked(fn),
			log,
			this.photos.candidates(snapshot.messages.at(-1)?.occurredAt ?? 0, Date.now()),
			question,
			this.quickReplies,
		);
		if (!routed) return;
		const { job } = routed;
		log.at("回答の準備");
		if (!(await this.canReply(routed, job.groupId))) return;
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
		const prepared = await this.prepareReply(planner, routed);
		if (!prepared) {
			if (routed.mode === "suggest") return;
			throw Error("Missing answer plan");
		}
		// Reading for a follow-up does not consume or replace an outstanding decision.
		const preserveQuestion =
			job.passive === true &&
			routed.mode === "read" &&
			!job.followupId &&
			this.questions.hasActive(prepared.owner, Date.now());
		const plan = reviewedPlan(prepared, routed.mode, preserveQuestion);
		const { commit, read, operation, listVersion, owner } = plan;
		let { answer, choices, generated } = plan;
		const improvement = operation?.action === "clarify" && !!operation.resumeImprovement;
		const deliverAnswer = async (
			text: string,
			buttons: QuickReply[] | undefined,
			proposalButtons: QuickReply[] | undefined,
		) => {
			const slot = this.reserveSuggestion(routed, proposalButtons);
			if (slot === false) return false;
			this.store.reviews.sending(messageId);
			log.beginDelivery();
			await sender
				.reply(job.replyToken, text, proposalButtons ?? buttons)
				.catch((error) => trackFailure(this.deliveries, slot, error));
			log.trace.delivery = "accepted";
			if (slot) this.deliveries.sent(slot);
			return true;
		};
		const finish = async () => {
			log.at(read ? "情報の照会" : "操作の実行");
			log.operation(!!operation);
			return read
				? await finalRead(read, log)
				: await this.operations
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
		};
		const ready = async () =>
			(await this.canReply(routed, job.groupId)) && planner.sourcesCurrent();
		await this.locked(async () => {
			await this.store.prune(Date.now());
			if (!this.answerIsCurrent(snapshot, job.followupId) || !(await ready())) return;
			this.prepareQuestion(owner, job.followupId, preserveQuestion);
			let proposalButtons: QuickReply[] | undefined;

			const outcome = await finish();
			if (outcome) {
				answer = outcome.text;
				choices = outcome.choices;
				proposalButtons = outcome.buttons;
				generated = !("failed" in outcome);
				log.operation(!!operation, generated);
			}
			if (!answer) throw Error("Missing answer");
			const text = Array.from(answer).slice(0, 2000).join("");
			// Serialize the final check, delivery, and recording against deletion.
			const speaker = snapshot.messages.at(-1)?.speaker;
			const buttons = this.conversationButtons(
				choices,
				speaker,
				improvement,
				text,
				`answer:${job.eventId}`,
				preserveQuestion,
			);
			if (!(await deliverAnswer(text, buttons, proposalButtons))) return;
			const questionId = this.trackQuestion(
				owner,
				text,
				generated,
				proposalButtons,
				improvement,
				choices,
				prepared.question,
				preserveQuestion,
			);
			log.trace.stop = finishTrace(
				log.trace,
				generated,
				!!(commit || read),
				!!operation,
				!!questionId,
			);
			this.store.reviews.accepted(
				messageId,
				Boolean(questionId ?? proposalButtons),
				planner.isPlainAnswer(generated, prepared),
				log.observations(generated),
				planner.correctedSearch,
				planner.rateLimited,
			);
			const id = `answer:${job.eventId}`;
			const proposal = markProposal(
				prepared.reconfirm,
				routed.requireApproval,
				Boolean(questionId ?? proposalButtons),
			);
			this.quickReplies.link(proposalButtons ?? buttons, id);
			await this.store
				.appendAssistant(id, text, Date.now(), sentId, routed.thread, questionId, proposal)
				.catch(() => {
					log.failure("conversation_record_failed");
					throw new Error("Answer recording failed");
				});
			planner.rememberTargets(id, messageId, operation, text, generated ? routed : undefined);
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
	private async answerPhotoQuestion(
		job: GenerationJob,
		snapshot: ConversationSnapshot,
		id: string,
		log: ReturnType<typeof conversationLog>,
	) {
		const latest = snapshot.messages.at(-1);
		log.at("画像の確認");
		if (!latest || !this.photos.has(id, Date.now())) return;
		const text = await analyzePhoto(
			id,
			createLineImageReader(this.env.LINE_CHANNEL_ACCESS_TOKEN ?? ""),
			this.generator(120_000, [], log),
			latest.text,
		);
		await this.locked(async () => {
			if (!this.answerIsCurrent(snapshot) || !this.photos.has(id, Date.now())) return;
			log.beginDelivery();
			await this.sendPhotoAnswer(job, id, text);
			log.trace.delivery = "accepted";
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
			if (this.finance.isStatementResponse(text)) {
				this.photos.forget(id);
				await this.finance.photo(job, id, text);
				return;
			}
			await this.sendPhotoAnswer(job, id, Array.from(text).slice(0, 2000).join(""));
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
				manageResearch(this.store.threads, command, Date.now()),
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
			weatherTrace: this.deliveries.weatherTrace(now),
			morningTrace: this.deliveries.weatherTrace(now, true),
			areas: this.store.reviews.areas(now),
			turns: this.store.reviews.outcomes(now),
			review: this.store.reviews.stats(now),
			secretary: this.store.reviews.secretary(now),
			analysis: this.store.reviews.analysis(now, this.env.CF_VERSION_METADATA?.id),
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
	async recordSent(id: string, text: string, garbageDay?: string) {
		await this.locked(async () => {
			await this.store.appendAssistant(
				`push:${id}`,
				text,
				Date.now(),
				id,
				undefined,
				undefined,
				!!garbageDay,
			);
			if (garbageDay) this.store.threads.linkNotice(id, garbageDay, ["get_garbage_schedule"]);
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
					text,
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
	private prepareQuestion(owner: string, followupId: string | undefined, preserve: boolean) {
		if (preserve) return;
		this.quickReplies.clearConversation(owner);
		if (followupId) this.closeQuestion(followupId);
	}
	private conversationButtons(
		choices: string[],
		speaker: string | undefined,
		improvement: boolean,
		text: string,
		anchor: string,
		preserve: boolean,
	) {
		if (preserve) return;
		return choices.length && speaker && speaker !== "unknown"
			? this.quickReplies.issue(
					choices.map((label) => ({
						label,
						choice: {
							kind: "conversation" as const,
							anchor,
							text: label,
							question: text.replace(/https?:\/\/[^\s]+/g, "").slice(0, 1000),
						},
					})),
					speaker,
					Date.now(),
					improvement ? PendingQuestions.ttl : undefined,
				)
			: undefined;
	}

	private trackQuestion(
		owner: string,
		text: string,
		generated: boolean,
		proposalButtons: QuickReply[] | undefined,
		improvement: boolean,
		choices: string[],
		question: boolean | undefined,
		preserve: boolean,
	) {
		if (preserve) return;
		this.questions.remove(owner);
		if (
			generated &&
			!proposalButtons &&
			owner !== "unknown" &&
			(improvement ||
				choices.length ||
				(question ?? /[？?]/u.test(text.replace(/https?:\/\/[^\s]+/g, ""))))
		)
			return this.questions.set(owner, text, Date.now(), improvement);
	}

	private async canReply(route: Routed, group: string) {
		if (route.mode !== "suggest") return true;
		const now = Date.now();
		if (route.photo || !this.deliveries.topicAllowed(route.thread, now)) return false;
		const jobs = this.store.threads.jobs;
		const available = route.proposeJob
			? jobs.canSuggest(route.thread, now)
			: jobs.topicAvailable(route.thread, now);
		return available && allowParticipation(this.env, this.deliveries, group);
	}
	private reserveSuggestion(route: Routed, buttons?: QuickReply[]) {
		if (route.mode !== "suggest") return;
		const now = Date.now();
		const slot = inlineSlot(now);
		if (!this.deliveries.reserve(slot, now, undefined, undefined, { thread: route.thread }))
			return false;
		if (route.proposeJob && buttons) this.store.threads.jobs.suggested(route.thread, now);
		return slot;
	}
	private followupCandidate(message: IncomingText, now: number) {
		if (message.quotedMessageId) {
			const id = this.store.threads.questionFor(message.quotedMessageId);
			return id ? this.questions.get(id, now) : undefined;
		}
		return !message.unsend &&
			!message.postback &&
			message.speaker &&
			message.speaker !== "unknown" &&
			message.text.length <= 2000
			? this.questions.candidate(
					message.occurredAt ?? 0,
					now,
					message.mentioned ? message.speaker : undefined,
				)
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
		const message = this.namedMessage({
			...raw,
			text: hidePrivateLinks(raw.text, this.env.MCP_RESOURCE),
		});
		const replyToBot =
			!!message.quotedMessageId &&
			(this.store.outgoing(message.quotedMessageId, now) !== undefined ||
				!!this.photos.quoted(message.quotedMessageId, now));
		const followup = this.followupCandidate(message, now);
		const bareLink = !message.unsend && !message.quotedMessageId && isBareUrl(message.text);
		const passive =
			!message.unsend &&
			!message.mentioned &&
			!replyToBot &&
			message.text.length <= 2000 &&
			this.routingCandidate(message);
		return {
			...message,
			mentioned: message.mentioned || replyToBot,
			...(followup && !bareLink ? { followupId: followup.id } : {}),
			...(passive ? { passive: true } : {}),
		};
	}

	async alarm() {
		this.questions.prune(Date.now());
		this.quickReplies.prune(Date.now());
		this.photos.prune(Date.now());
		this.finance.prune();
		await this.locked(() => this.store.prune(Date.now()));
		await this.ctx.storage.setAlarm(Date.now() + 3600000);
	}
}

async function researchKey(input: import("../application/ports/research").ResearchCommand) {
	if (input.type !== "create_agent_job") return input;
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input.key));
	return {
		...input,
		key: Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join(""),
	};
}

// Model selection can prepare a proposal. Only validated operations can reach the executor.
function reviewedPlan(
	plan: ReturnType<typeof preparedTurn>,
	mode: Routed["mode"],
	pending: boolean,
) {
	if (mode !== "read") return plan;
	const { operation, commit } = plan;
	if (
		commit ||
		(operation &&
			!["clarify", "confirm_change", "confirm_dates", "confirm_erase", "finance_preview"].includes(
				operation.action,
			))
	)
		throw Error("Unconfirmed change");
	if (pending && operation && operation.action !== "clarify")
		return preparedTurn(
			{
				answer:
					"まだ確認待ちの内容があります。先にそちらを確定またはキャンセルしてください。今回の変更はしていません。",
			},
			plan.owner,
		);
	return plan;
}

function markProposal(reconfirm: boolean, requireApproval: boolean, question: boolean) {
	return reconfirm || (requireApproval && question);
}

async function finalRead(
	read: () => Promise<string>,
	log: import("../infrastructure/observability/diagnostics").ConversationLog,
) {
	try {
		return { text: await read(), choices: [], buttons: undefined };
	} catch {
		log.trace.failure = "read";
		return {
			text: `照会を完了できませんでした。登録の有無は未確認です。（確認コード ${log.reference}）`,
			choices: [],
			buttons: undefined,
			failed: true,
		};
	}
}
