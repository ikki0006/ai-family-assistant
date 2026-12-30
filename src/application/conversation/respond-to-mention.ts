import type { Diagnostics } from "../ports/diagnostics";
import type { GenerationQueue } from "../ports/generation-queue";
import type { ReplySender } from "../ports/reply-sender";
import type { TextGenerator } from "../ports/text-generator";
import { AiUsageLimitError } from "../ports/text-generator";
import { secretaryPrompt } from "../prompts/secretary";
import type { MemoryReference } from "./conversation";
import { parseReplyChoices } from "./reply-choices";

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
	generator?: TextGenerator,
	diagnostics?: Diagnostics,
	jobs?: GenerationQueue,
	now: () => number = Date.now,
) {
	return async (message: IncomingText): Promise<void> => {
		if (!canRespond(message, allowedGroupId)) return;
		const text = message.text.trim();
		if (!text) return;
		if (text.toLowerCase() === "ping") {
			await sender.reply(message.replyToken, "pong");
			return;
		}
		if (text === "グループID" || text.toLowerCase() === "グループid") return;
		if (text.length > 2000) {
			await sender.reply(message.replyToken, "一度に送る文章は2,000文字以内にしてください。");
			return;
		}
		if (!generator) {
			diagnostics?.failure("llm_not_configured");
			await sender.reply(message.replyToken, "AIの接続設定がまだ完了していません。");
			return;
		}
		if (jobs) {
			await enqueueGeneration(jobs, message, allowedGroupId, text, now(), diagnostics);
			return;
		}
		await respondImmediately(sender, generator, message.replyToken, text, now);
	};
}

async function enqueueGeneration(
	jobs: GenerationQueue,
	message: IncomingText,
	allowedGroupId: string,
	text: string,
	at: number,
	diagnostics: Diagnostics | undefined,
) {
	if (!message.eventId) {
		diagnostics?.failure("invalid_payload");
		return;
	}
	await jobs.enqueue({
		eventId: message.eventId,
		...(message.passive ? { passive: true } : {}),
		...(message.followupId ? { followupId: message.followupId } : {}),
		...(message.quotedMessageId ? { quotedMessageId: message.quotedMessageId } : {}),
		groupId: allowedGroupId,
		text: message.memory ? "" : text,
		...(message.memory ? { memory: message.memory } : {}),
		replyToken: message.replyToken,
		receivedAt: at,
	});
	return;
}

async function respondImmediately(
	sender: ReplySender,
	generator: TextGenerator,
	replyToken: string,
	text: string,
	now: () => number,
) {
	let answer: string;
	try {
		const raw = await generator.generate({
			system: secretaryPrompt(now(), false),
			messages: [{ role: "user", content: text }],
		});
		const reply = parseReplyChoices(raw);
		answer = [reply.text, ...reply.choices].join("\n");
		if (!answer) throw new Error("Empty model response");
	} catch (error) {
		await sender.reply(
			replyToken,
			error instanceof AiUsageLimitError
				? "AIの残高不足、または予算・利用回数の上限により、今は回答できません。"
				: "今は回答を作れませんでした。少し待ってから、もう一度話しかけてください。",
		);
		return;
	}
	const characters = Array.from(answer);
	const reply =
		characters.length > 2000
			? `${characters.slice(0, 2000).join("")}\n（長いため、ここまで表示しています）`
			: answer;
	await sender.reply(replyToken, reply);
}

function canRespond(message: IncomingText, allowedGroupId: string): boolean {
	return (
		Boolean(allowedGroupId) &&
		message.chatType === "group" &&
		message.groupId === allowedGroupId &&
		Boolean(message.mentioned || message.passive || message.followupId)
	);
}
