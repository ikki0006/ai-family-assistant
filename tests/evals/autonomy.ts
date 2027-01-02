import { consult } from "../../src/application/balances/consult";
import { reviewMonth } from "../../src/application/balances/review-month";
import { routeConversation } from "../../src/application/decisions/route-conversation";
import { handleImprovement } from "../../src/application/improvements/handle-improvement";
import {
	investigation,
	investigationRequest,
} from "../../src/application/improvements/investigation";
import type { AssetPanel } from "../../src/application/ports/assets";
import { chooseSuggestion } from "../../src/application/proactive/suggest";
import { hidePrivateLinks } from "../../src/bootstrap/document-link";
import { defaults } from "../../src/domain/proactive/schedule";
import { weatherAdvice } from "../../src/domain/proactive/weather";
import { findImprovementPull } from "../../src/infrastructure/github/improvement-pull";

const day = "2030-05-10";
const now = Date.parse(`${day}T08:00:00+09:00`);
const no = { noul: 0, confidence: 1 };
const question = "4月にどれくらい使った？";
function route(text: string, choice: string, passive = false) {
	return routeConversation(
		{
			recent: [{ id: "synthetic", text, day, occurredAt: now, speaker: "member", role: "user" }],
			passive,
			candidates: [],
		},
		{
			async decide() {
				return {
					intent: { choice, confidence: 1 },
					directed_to_bot: no,
					should_participate: no,
					schedule_read: no,
					thread: { choice: "new", confidence: 1 },
				};
			},
		},
	);
}
async function month(text: string, prior?: string) {
	const result = await route(text, "spending");
	if (result.intent !== "spending" || result.mode !== "read") return false;
	const at = Date.parse("2030-06-10T08:00:00+09:00");
	const reads: string[] = [];
	const panel = {
		async monthlyReview(target?: string) {
			reads.push(target ?? "");
			return {
				funds: { month: "2030-06" },
				cards: {
					current: { month: target, source: "架空カード", complete: true },
					total: 1256,
					previous: null,
					shops: [{ shop: "架空店", count: 1, yen: 1256 }],
					purposes: [],
					differences: [],
					cards: [],
				},
			};
		},
	} as unknown as AssetPanel;
	const answer = await consult(panel, result.intent, text, undefined, {
		at,
		factsOnly: true,
		resolvedMonth: prior ? reviewMonth(prior, { at: at - 10000 }) : undefined,
	});
	return (
		reads.length === 1 &&
		reads[0] === "2030-04" &&
		answer.includes("2030-04") &&
		answer.includes("1,256円")
	);
}
function weather(chance: number) {
	return weatherAdvice({ ...defaults, weather: "tokyo" }, { day, key: day, kind: "morning" }, now, {
		issued: now - 3 * 3600000,
		rain: [{ at: now + 4 * 3600000, chance }],
		temperatures: [],
	});
}
function delivery(days: number, available = true) {
	return investigation(null, () => available, null, null, days);
}
function analysis(assetFollowups: number, available = true) {
	const stats = {
		assetLimited: 2,
		assetFollowups,
		completed: 0,
		verified: 0,
		replanned: 0,
		incomplete: 0,
		insufficient: 0,
		malformed: 0,
		disallowed: 0,
		exhausted: 0,
		failed: 0,
		dismissed: 0,
	};
	return investigation(null, () => available, stats);
}
async function approval(item: ReturnType<typeof investigation>, key: string, requirement: string) {
	if (!item || item.key !== key) return false;
	const result = await chooseSuggestion([item], defaults, now, {
		generate: async () => '{"index":0,"hint":"discuss"}',
	});
	if (result.choice?.kind !== "improvement" || investigationRequest(false, () => item.key))
		return false;
	const spec = investigationRequest(true, () => item.key);
	if (!spec?.includes(requirement)) return false;
	const request = {
		id: "a".repeat(36),
		version: 1,
		status: "pending" as const,
		groupId: "family",
		specification: spec,
	};
	const calls: string[] = [];
	let claimed = false;
	const send = (text: string) =>
		handleImprovement(
			{ text, groupId: "family", eventId: "test" },
			{
				repository: {
					create: async () => request,
					get: async () => request,
					cancel: async () => true,
					claim: async () => {
						if (claimed) return false;
						claimed = true;
						return true;
					},
					finish: async () => {},
				},
				dispatcher: {
					dispatch: async (r) => {
						calls.push(r.specification);
					},
				},
			},
		);
	const ask = await send(`改善：${spec}`);
	if (!ask?.includes("承認してPR作成") || calls.length) return false;
	await send(`改善承認 ${request.id} 1`);
	await send(`改善承認 ${request.id} 1`);
	if (calls.join("") !== spec) return false;
	const repo = { full_name: "ikki0006/ai-family-assistant" };
	const pr = await findImprovementPull(request.id, 1, async () =>
		Response.json([
			{
				number: 7,
				draft: true,
				base: { ref: "main", repo },
				user: { login: "github-actions[bot]" },
				head: { ref: `improvement/${request.id}-v1`, repo },
			},
		]),
	);
	return pr?.number === 7;
}
export const autonomy = [
	{ id: "action.month", expected: "指定月の支出を家計から照会する", check: () => month(question) },
	{
		id: "action.correction",
		expected: "同じ話題の訂正に月を聞き直さず再照会する",
		check: () => month("取り込んだカード分を見て", question),
	},
	{
		id: "action.weather",
		expected: "平日の朝に午後の雨への備えを提案する",
		check: () => !!weather(80)?.message.includes("傘"),
	},
	{
		id: "action.investigation",
		expected: "別日の送信拒否を相談し承認後一度だけ起動して模擬Draft PRを照合する",
		check: () => approval(delivery(2), "improvement:delivery", "再送"),
	},
	{
		id: "action.analysis",
		expected: "支出の再質問から改善を提案し承認後だけ模擬PRへ進む",
		check: () => approval(analysis(2), "improvement:analysis", "繰り返し"),
	},
	{
		id: "rest.analysis",
		expected: "分類の不足だけや見送り済みの支出分析では提案しない",
		check: () => !analysis(0) && !analysis(1) && !analysis(2, false),
	},
	{ id: "rest.weather", expected: "条件外の天気について提案しない", check: () => !weather(10) },
	{
		id: "rest.delivery",
		expected: "同日だけの拒否や見送り済みの相談を繰り返さない",
		check: () => !delivery(1) && !delivery(2, false),
	},
	{
		id: "rest.link",
		expected: "共有されたURLだけで読み取りを開始しない",
		async check() {
			const r = await route("https://example.test/story", "other", true);
			return r.mode === "observe" && !r.intent;
		},
	},
	{
		id: "rest.private",
		expected: "接続用のURLを外部取得の対象から外す",
		check: () =>
			!hidePrivateLinks(
				"https://assistant.example.test/mcp",
				"https://assistant.example.test/mcp",
			).includes("assistant.example.test"),
	},
];
