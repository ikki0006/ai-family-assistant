import type { IncomingText } from "../application/conversation/respond-to-mention";
import { removalTarget } from "../application/memory/memory-commands";
import {
	memoryCommand,
	memoryInventory,
	organizationCandidates,
	scheduleInventory,
	scopedFacts,
} from "../application/memory/memory-commands";
import { organizeMemory } from "../application/memory/organize-memory";
import { rememberText } from "../application/memory/remember-text";
import type { LongTermMemory } from "../application/ports/long-term-memory";
import type { MemoryJob } from "../application/ports/long-term-memory";
import type { MemoryRemoval } from "../application/ports/quick-reply";
import type { ReplySender } from "../application/ports/reply-sender";
import { manageProfile, parseProfileCommand } from "../application/profiles/manage-profile";

import type { PendingQuestions } from "../infrastructure/memory/pending-questions";
import type { PhotoReferences } from "../infrastructure/memory/photo-references";
import type { QuickReplies } from "../infrastructure/memory/quick-replies";
import type { SessionConversationStore } from "../infrastructure/memory/session-conversation-store";
import { createFamilyProfiles } from "../infrastructure/persistence/d1/family-profiles";
import { createLongTermMemory } from "../infrastructure/persistence/d1/long-term-memory";
import { createReminderRepository } from "../infrastructure/persistence/d1/reminders";
import { scheduleImprovement } from "./automatic-improvement";
import { collectionStore } from "./collection-check";
import type { Bindings } from "./create-app";

export class ConversationMemory {
	constructor(
		private bindings: () => Bindings,
		private store: SessionConversationStore,
		private quickReplies: QuickReplies,
		private questions: PendingQuestions,
		private photos: PhotoReferences,
		private locked: <T>(fn: () => Promise<T>) => Promise<T>,
		private generator: (ms: number) => import("../application/ports/text-generator").TextGenerator,
	) {}
	private get env() {
		return this.bindings();
	}
	private organizing = false;
	async flushMemoryDeletions(group: string) {
		const pending = this.store.pendingMemoryDeletions();
		if (!pending.length) return;
		if (pending.includes("*") || pending.includes("profiles:*")) {
			this.quickReplies.clear();
			this.questions.clear();
		} else {
			this.quickReplies.clearDetached();
			this.questions.clearDetached();
		}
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
		await scheduleImprovement(this.env, this.store.reviews, now);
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
			organizationCandidates(
				existing.filter((f) => !f.key.startsWith("explicit:")),
				batch.messages.map((m) => m.text).join("\n"),
			),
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
			await this.store.completeMemory(batch, result.summary, result.topic, result.reviews);
			this.store.releaseMemory(token);
		});
	}

	async removal(incoming: IncomingText, group: string, id: string, now: number) {
		if (!this.env.DB || !incoming.messageId) return;
		const repo = createLongTermMemory(this.env.DB);
		const fact = scopedFacts(await repo.list(group, now), incoming.speaker, now).find(
			(f) => f.id === id,
		);
		return fact && removalTarget(fact, incoming.messageId);
	}
	private async forgetFact(
		repo: LongTermMemory,
		group: string,
		id: string,
		owner: string | undefined,
		now: number,
		expected?: MemoryRemoval,
	): Promise<string> {
		const fact = scopedFacts(await repo.list(group, now), owner, now).find((f) => f.id === id);
		if (!fact) return "その記憶は見つかりません。記憶一覧でIDを確認してください。";
		if (
			!expected ||
			!this.store.hasUserMessage(expected.source) ||
			expected.id !== id ||
			expected.updatedAt !== fact.updatedAt ||
			expected.text !== fact.text ||
			expected.personal !== (fact.subject !== "family")
		)
			return "依頼か記憶が変わったため削除していません。";
		await this.forgetSources(group, fact.sourceIds, now);
		return "記憶と根拠の発言、派生する要約・回答を削除しました。同じ発言を根拠にした他の記憶も削除されます。";
	}

	async handleMemoryCommand(
		incoming: IncomingText,
		group: string,
		now: number,
		sender: ReplySender,
		expected?: MemoryRemoval,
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
				response = memoryInventory(
					scopedFacts(await repo.list(group, now), incoming.speaker, now),
					command.page,
				);
				break;
			case "schedules":
				response = scheduleInventory(
					await createReminderRepository(this.env.DB).list(group),
					await collectionStore(this.env.DB, group).load(),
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
				response = await this.forgetFact(
					repo,
					group,
					command.id,
					incoming.speaker ?? undefined,
					now,
					expected,
				);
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

	async handleProfileCommand(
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
}
