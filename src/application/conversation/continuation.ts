import type { ConversationMessage } from "./conversation";

export const monthlyHistory =
	"家族の資産を照会しました。月次集計の内訳は対象月の資産データを再照会してください。";
const timeRange =
	/[0-9]{1,2}(?:時(?:[0-9]{1,2}分)?|:[0-9]{2})(?:〜|~|から|[-–—])(?:午前|午後)?[0-9]{1,2}(?:時|:)/u;

export function precedingExchange(messages: ConversationMessage[]) {
	const [user, reply, latest] = messages.slice(-3);
	if (user?.role !== "user" || reply?.role !== "assistant" || latest?.role !== "user") return;
	if (!user.speaker || user.speaker === "unknown" || user.speaker !== latest.speaker) return;
	const elapsed = latest.occurredAt - reply.occurredAt;
	if (elapsed < 0 || elapsed > 5 * 60_000) return;
	return { user, reply, latest };
}

export function clarification(request: string, prior: string, kind: string) {
	if (kind !== "departure" && kind !== "relative") return;
	if (!timeRange.test(prior.normalize("NFKC").replace(/\s+/gu, ""))) return;
	const delay = request.normalize("NFKC").match(/[0-9]{1,3}\s*(?:分|時間)前/u)?.[0];
	const target = kind === "departure" ? "出発時刻" : "予定の開始時刻";
	return `${delay ?? "事前"}の通知ですね。${target}は何時にしますか？`;
}
