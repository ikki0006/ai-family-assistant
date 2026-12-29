import type { ConversationMessage } from "./conversation";

import { improvementFollowup } from "../improvements/handle-improvement";

const relativeReminder =
	/^(家を?出る|出発(?:する)?|その|それの)?([0-9]{1,3}分|[0-9]{1,2}時間)前に(?:リマインド|通知)(?:して(?:ください|ね)?|お願い(?:します)?)$/u;
const timeRange =
	/[0-9]{1,2}(?:時(?:[0-9]{1,2}分)?|:[0-9]{2})(?:〜|~|から|[-–—])(?:午前|午後)?[0-9]{1,2}(?:時|:)/u;

function continuationIntent(text: string, answer: string) {
	if (improvementFollowup(text)) return {};
	const request = text
		.normalize("NFKC")
		.replace(/\s+/gu, "")
		.replace(/[。!?]+$/u, "");
	if (/^(?:他には?|ほかには?|それは?違うよ?)$/u.test(request)) return {};
	const match = relativeReminder.exec(request);
	if (!match) return;
	const prior = answer.normalize("NFKC").replace(/\s+/gu, "");
	if (!/[0-9]{1,2}(?:時|:)/u.test(prior)) return;
	const departure = match[1]?.startsWith("家") || match[1]?.startsWith("出発");
	if (departure && !/(?:出発|家を?出|自宅を?出)/u.test(prior)) return;
	if (!timeRange.test(prior)) return {};
	const target = departure ? "出発時刻" : "予定の開始時刻";
	return {
		clarification: `${match[2]}前の通知ですね。${target}は何時にしますか？`,
	};
}

export function precedingExchange(messages: ConversationMessage[]) {
	const [user, reply, latest] = messages.slice(-3);
	if (user?.role !== "user" || reply?.role !== "assistant" || latest?.role !== "user") return;
	if (!user.speaker || user.speaker === "unknown" || user.speaker !== latest.speaker) return;
	const elapsed = latest.occurredAt - reply.occurredAt;
	if (elapsed < 0 || elapsed > 5 * 60_000) return;
	return { user, reply, latest };
}
export function immediateContinuation(messages: ConversationMessage[]) {
	const pair = precedingExchange(messages);
	if (!pair) return;
	const { user, reply, latest } = pair;
	const intent = continuationIntent(latest.text, reply.text);
	if (intent) return { userId: user.id, replyId: reply.id, ...intent };
}
