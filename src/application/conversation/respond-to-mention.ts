import type { Diagnostics } from "../ports/diagnostics";
import type { GenerationQueue } from "../ports/generation-queue";
import type { ReplySender } from "../ports/reply-sender";
import type { MemoryReference } from "./conversation";

export interface IncomingText {
	eventId?: string;
	image?: boolean;
	file?: { kind: "csv" | "pdf"; size: number; paypay: boolean };
	postback?: string;
	quotedMessageId?: string;
	passive?: boolean;
	followupId?: string;
	messageId?: string;
	speaker?: string;
	occurredAt?: number;
	memory?: MemoryReference;
	unsend?: boolean;
	chatType: "user" | "group" | "room";
	groupId: string | undefined;
	mentioned: boolean;
	text: string;
	replyToken: string;
}

export function createRespondToMention(
	sender: ReplySender,
	allowedGroupId: string,
	jobs: GenerationQueue | undefined,
	diagnostics?: Diagnostics,
	now: () => number = Date.now,
) {
	return async (message: IncomingText): Promise<void> => {
		if (!canRespond(message, allowedGroupId, !!jobs)) return;
		const text = message.text.trim();
		if (!text) return;
		if (text.toLowerCase() === "ping") {
			await sender.reply(message.replyToken, "pong");
			return;
		}
		if (text.toLowerCase() === "グループid") return;
		if (text.length > 2000) {
			await sender.reply(message.replyToken, "一度に送る文章は2,000文字以内にしてください。");
			return;
		}
		if (!jobs) {
			diagnostics?.failure("llm_not_configured");
			await sender.reply(message.replyToken, "AIの接続設定がまだ完了していません。");
			return;
		}
		await enqueueGeneration(jobs, message, allowedGroupId, now(), diagnostics);
	};
}

async function enqueueGeneration(
	jobs: GenerationQueue,
	message: IncomingText,
	allowedGroupId: string,
	receivedAt: number,
	diagnostics?: Diagnostics,
) {
	if (!message.eventId || !message.memory) {
		diagnostics?.failure("invalid_payload");
		return;
	}
	await jobs.enqueue({
		eventId: message.eventId,
		...(message.passive ? { passive: true } : {}),
		...(message.followupId ? { followupId: message.followupId } : {}),
		...(message.quotedMessageId ? { quotedMessageId: message.quotedMessageId } : {}),
		groupId: allowedGroupId,
		text: "",
		memory: message.memory,
		replyToken: message.replyToken,
		receivedAt,
	});
}

function canRespond(message: IncomingText, allowedGroupId: string, configured: boolean): boolean {
	return (
		Boolean(allowedGroupId) &&
		message.chatType === "group" &&
		message.groupId === allowedGroupId &&
		Boolean(message.mentioned || message.followupId || (configured && message.passive))
	);
}
