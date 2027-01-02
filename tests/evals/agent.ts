import { scheduleConfirmation } from "../../src/application/agent/approval-policy";
import { answerWithSearch } from "../../src/application/conversation/answer-with-search";
import { parseReplyChoices } from "../../src/application/conversation/reply-choices";
import { createRespondToMention } from "../../src/application/conversation/respond-to-mention";
import { routeConversation } from "../../src/application/decisions/route-conversation";
import { handleImprovement } from "../../src/application/improvements/handle-improvement";
import { investigation } from "../../src/application/improvements/investigation";
import { candidates, chooseSuggestion } from "../../src/application/proactive/suggest";
import { defaults } from "../../src/domain/proactive/schedule";
import { correctReminderClaim, reviewTime } from "../../src/domain/reminders/review";
import { autonomy } from "./autonomy";
import { deliveries, preparations } from "./briefings";
import { reviews, workflows } from "./workflow";

type Scenario = { id: string; expected: string; check: () => boolean | Promise<boolean> };
const day = "2030-05-10";
const now = Date.parse(`${day}T08:00:00+09:00`);
const message = {
	id: "synthetic",
	role: "user" as const,
	speaker: "member",
	text: "その20分前に教えて",
	day,
	occurredAt: now,
};
const no = { noul: 0, confidence: 1 };
function route(directed: number, confidence: number, passive = true, read = false) {
	return routeConversation(
		{ recent: [message], candidates: [{ id: "trip", messages: [] }], passive },
		{
			async decide() {
				return {
					directed_to_bot: { noul: directed, confidence: 1 },
					should_participate: no,
					schedule_read: read ? { noul: 1, confidence: 1 } : no,
					thread: { choice: "t0", confidence },
				};
			},
		},
	);
}

const routing: Scenario[] = [
	{
		id: "route.uncertain",
		expected: "返信の下限では読み取りに限り、低信頼の話題を結合せず確認を引き継がない",
		async check() {
			const r = await route(0.6, 0.79);
			return (
				r.mode === "read" &&
				r.approval === true &&
				r.thread === undefined &&
				!r.answered &&
				!r.continued
			);
		},
	},
	{
		id: "route.silent",
		expected: "宛先の根拠が弱い雑談には割り込まない",
		async check() {
			return (await route(0.59, 0.2)).mode === "observe";
		},
	},
	{
		id: "route.read",
		expected: "明示の予定照会は一致した話題の読み取りに進む",
		async check() {
			const r = await route(0, 0.8, false, true);
			return r.mode === "read" && r.thread === "trip";
		},
	},
	{
		id: "route.outage",
		expected: "AI未設定時は明示の呼びかけに設定エラーを返し、雑談には介入しない",
		async check() {
			const replies: string[] = [];
			const respond = createRespondToMention(
				{
					reply: async (token) => {
						replies.push(token);
					},
				},
				"family",
				undefined,
			);
			const input = {
				chatType: "group" as const,
				groupId: "family",
				text: message.text,
				eventId: "event",
				memory: { messageId: message.id, epoch: 0 },
			};
			await respond({ ...input, mentioned: false, passive: true, replyToken: "chatter" });
			await respond({ ...input, mentioned: true, replyToken: "direct" });
			return replies.length === 1 && replies[0] === "direct";
		},
	},
];

const line: Scenario[] = [
	{
		id: "line.choices",
		expected: "本文が重複した出力でも選択肢を分離して強調記号を除く",
		check() {
			const r = parseReplyChoices(
				'**出発時刻は？**\n{"text":"出発時刻は？","choices":["朝","昼"]}',
			);
			return (
				r.text === "出発時刻は？" &&
				r.choices.length === 2 &&
				r.choices[0] === "朝" &&
				r.choices[1] === "昼"
			);
		},
	},
	{
		id: "line.truncated",
		expected: "途中で切れた選択肢JSONは本文にもボタンにも出さない",
		check() {
			const r = parseReplyChoices('出発時刻は？\n{"choices":["朝",');
			return r.text === "出発時刻は？" && !r.choices.length;
		},
	},
	{
		id: "line.duplicate",
		expected: "重複したボタンを表示せず本文を残す",
		check() {
			const r = parseReplyChoices('{"text":"時刻は？","choices":["朝","朝"]}');
			return r.text === "時刻は？" && !r.choices.length;
		},
	},
];

const entry = {
	title: "架空の乗車券",
	kind: "once" as const,
	at: "2030-05-11T08:00:00+09:00",
	interval: 1,
};
const target = { id: "reminder", key: "synthetic", version: 7 };
async function dispatch(text: string) {
	const request = {
		id: "a".repeat(36),
		version: 1,
		specification: "架空の提案",
		status: "pending" as const,
		groupId: "family",
	};
	let calls = 0;
	let claims = 0;
	await handleImprovement(
		{ text, eventId: "test", groupId: "family" },
		{
			repository: {
				create: async () => request,
				get: async () => request,
				cancel: async () => true,
				claim: async () => {
					claims++;
					return true;
				},
				finish: async () => {},
			},
			dispatcher: {
				dispatch: async () => {
					calls++;
				},
			},
		},
	);
	return calls === 0 && claims === 0;
}
const approval: Scenario[] = [
	{
		id: "approval.delete",
		expected: "削除は版を保持して確認に進む",
		check() {
			const command = { ...target, type: "change_reminder" as const, op: "delete" as const };
			const plan = scheduleConfirmation(command, entry.title)?.operation;
			return (
				plan?.action === "confirm_change" &&
				plan.change.type === "schedule" &&
				plan.change.command.type === "change_reminder" &&
				plan.change.command.op === "delete" &&
				plan.change.command.version === 7 &&
				plan.change.command.id === "reminder"
			);
		},
	},
	{
		id: "approval.overwrite",
		expected: "明示依頼でも予定の上書きは確認する",
		check() {
			return (
				scheduleConfirmation({ ...target, type: "update_reminder", entry }, "架空の予定")?.operation
					.action === "confirm_change"
			);
		},
	},
	{
		id: "approval.inferred",
		expected: "推定依頼の新規登録は確認し、明示した新規登録は直接進める",
		check() {
			const command = { type: "create_reminder" as const, key: "new", entry };
			return (
				scheduleConfirmation(command, undefined, true)?.operation.action === "confirm_change" &&
				!scheduleConfirmation(command, undefined)
			);
		},
	},
	{
		id: "approval.text",
		expected: "文章での同意だけで改善Actionsを起動しない",
		check: () => dispatch("それでお願い"),
	},
	{
		id: "approval.stale",
		expected: "版が古い改善依頼は実行権を取得しない",
		check: () => dispatch(`改善承認 ${"a".repeat(36)} 2`),
	},
];

async function suggest(output: string) {
	const event = {
		title: "架空の旅行",
		start: `${day} 09:00`,
		endExclusive: `${day} 10:00`,
		allDay: false,
	};
	const items = candidates(
		defaults,
		{ day, kind: "morning", key: "example" },
		now,
		[],
		[{ ...event, title: "非公開" }, event],
	);
	return chooseSuggestion(items, defaults, now, { generate: async () => output });
}
const initiative: Scenario[] = [
	{
		id: "suggest.registration",
		expected: "未実行の完了宣言は後続の質問があっても確認に直す",
		check: () =>
			correctReminderClaim(
				"2030年5月10日11時に通知して",
				"登録しました。他にも通知しますか？",
				now,
			)?.includes("11:00") === true,
	},
	{
		id: "suggest.ambiguous-time",
		expected: "時刻の幅がある過去の依頼を自発通知の候補にしない",
		check: () => reviewTime("2030年5月10日11時から12時に通知して", now) === undefined,
	},
	{
		id: "suggest.visible",
		expected: "公開された予定だけを準備提案に使う",
		async check() {
			return (await suggest('{"index":0,"hint":"pack"}')).choice?.text === "架空の旅行";
		},
	},
	{
		id: "suggest.unknown",
		expected: "候補外の番号で提案しない",
		async check() {
			return (await suggest('{"index":1,"hint":"route"}')).decision === "failed";
		},
	},
	{
		id: "suggest.invalid",
		expected: "壊れたモデル出力で提案しない",
		async check() {
			return (await suggest('{"index":')).decision === "failed";
		},
	},
	{
		id: "suggest.decline",
		expected: "見送りと生成失敗を区別する",
		async check() {
			return (await suggest('{"index":null}')).decision === "declined";
		},
	},
];
export const scenarios: Scenario[] = [
	...autonomy,
	...routing,
	...line,
	...approval,
	...initiative,
	...workflows,
	...preparations,
	...deliveries,
	...reviews,
	{
		id: "review.search-context",
		expected: "選択後は元の条件で1回検索し、出典を添える",
		async check() {
			const queries: string[] = [];
			const choice = { previous: ["架空駅で食事する場所を探して"], latest: "選択した回答: 洋食" };
			const answer = await answerWithSearch(
				{ system: "", messages: [{ role: "user", content: choice.latest }] },
				{
					generate: async ({ messages }) => {
						if (messages.length > 1) return "候補";
						const content = messages[0]?.content ?? "";
						return content.includes("架空駅") && content.includes("洋食")
							? '{"query":"架空駅 洋食"}'
							: '{"query":null}';
					},
				},
				{
					search: async (query) => {
						queries.push(query);
						return [{ title: "候補", url: "https://example.test/menu", content: "架空駅の洋食" }];
					},
				},
				async () => true,
				now,
				choice,
			);
			return (
				queries.length === 1 &&
				queries[0] === "架空駅 洋食" &&
				answer.text.includes("https://example.test/menu")
			);
		},
	},
	{
		id: "review.cross-area",
		expected: "同じ機能で繰り返した対応漏れだけを調査候補にする",
		check() {
			const row = { area: "tasks" as const, label: "タスク", unused: 1, silent: 0, handled: 3 };
			return (
				!investigation(null, () => true, null, [row, { ...row, area: "calendar" }]) &&
				investigation(null, () => true, null, [{ ...row, silent: 1 }])?.key ===
					"improvement:area:tasks"
			);
		},
	},
];
