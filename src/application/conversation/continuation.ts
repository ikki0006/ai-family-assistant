import type { ConversationMessage } from "./conversation";

const timeRange =
	/[0-9]{1,2}(?:時(?:[0-9]{1,2}分)?|:[0-9]{2})(?:〜|~|から|[-–—])(?:午前|午後)?[0-9]{1,2}(?:時|:)/u;

export function precedingExchange(messages: ConversationMessage[]) {
	const [user, reply, latest] = messages.slice(-3);
	if (user?.role !== "user" || reply?.role !== "assistant" || latest?.role !== "user") return;
	if (!user.speaker || user.speaker === "unknown" || user.speaker !== latest.speaker) return;
	if (latest.occurredAt < reply.occurredAt) return;
	return { user, reply, latest };
}

export function clarification(request: string, prior: string, kind: string) {
	if (kind !== "departure" && kind !== "relative") return;
	if (!timeRange.test(prior.normalize("NFKC").replace(/\s+/gu, ""))) return;
	const delay = request.normalize("NFKC").match(/[0-9]{1,3}\s*(?:分|時間)前/u)?.[0];
	const target = kind === "departure" ? "出発時刻" : "予定の開始時刻";
	return `${delay ?? "事前"}の通知ですね。${target}は何時にしますか？`;
}

// Keep only consecutive, delivered answers in this same speaker's exchange.
// A weakly directed reply cannot use tools or retrieve additional history.
export function linkedAnswers(
	messages: ConversationMessage[],
	anchor: string | undefined,
	linked: (request: string, reply: string) => boolean,
) {
	if (!anchor) return [];
	const answers: ConversationMessage[] = [];
	for (let end = messages.length; end >= 3 && answers.length < 5; end -= 2) {
		const pair = precedingExchange(messages.slice(end - 3, end));
		if (
			!pair ||
			(!answers.length && pair.reply.id !== anchor) ||
			!pair.reply.id.startsWith("answer:") ||
			pair.user.id.startsWith("postback:") ||
			!linked(pair.user.id, pair.reply.id)
		)
			break;
		answers.unshift(pair.reply);
	}
	return answers;
}

export function deliveredReplies(
	messages: ConversationMessage[],
	anchor: string | undefined,
	linked: (request: string, reply: string) => boolean,
) {
	return linkedAnswers(messages.slice(-7), anchor, linked).map((reply) =>
		reply.text.slice(0, 1200),
	);
}
