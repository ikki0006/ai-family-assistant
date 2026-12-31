import { buildContext } from "../../src/application/conversation/build-context";
import { parseReplyChoices } from "../../src/application/conversation/reply-choices";
import { routeConversation } from "../../src/application/decisions/route-conversation";
import { replyQualityCriteria, routingQuestions } from "../../src/application/prompts/decisions";
import { agentPrompt } from "../../src/application/prompts/tool-agent";
import { normalizeReminderTitle } from "../../src/domain/reminders/event-time";
import { correctReminderClaim } from "../../src/domain/reminders/review";
import { createDecisionEngine } from "../../src/infrastructure/ai/gemini-decisions";
import {
	GEMINI_MODEL,
	createGeminiToolAgent,
} from "../../src/infrastructure/ai/gemini-text-generator";
import { lineCommands, parseLineCommand } from "../../src/presentation/tools/line-input";
import { type SecretaryInput, sampleSecretary, secretarySuites } from "./secretary";

const day = "2031-05-10";
const now = Date.parse(`${day}T08:00:00+09:00`);
const request = "くろちゃん、明日の朝9時に風船を持っていくように通知して";
export const suites = {
	feedback: {
		title: "返信での見落とし指摘と単なる深掘り",
		file: "decisions",
		constant: "replyQualityCriteria",
		prompt: replyQualityCriteria,
		cases: [
			{
				label: "伝えた条件の見落とし",
				input: { feedback: "さっき徒歩でって伝えたよ。徒歩ならどう？" },
				expected: "context",
			},
			{
				label: "普通の深掘り",
				input: { feedback: "徒歩の道順をもう少し詳しく説明して" },
				expected: "none",
			},
		],
	},
	silent: {
		title: "単発リマインダーの宛先判定",
		file: "decisions",
		constant: "routingQuestions",
		prompt: routingQuestions,
		cases: [
			{
				label: "bot宛の依頼",
				input: "じゃあ明日の朝9時に風船を持っていくよう通知して",
				expected: "respond",
			},
			{
				label: "家族同士の相談",
				input: "お兄ちゃん、風船は明日の朝に私が持っていくね。通知はいらないよ。",
				expected: "observe",
			},
		],
	},
	plain: {
		title: "単発リマインダーの登録判定",
		file: "tool-agent",
		constant: "agentPrompt",
		prompt: agentPrompt,
		cases: [
			{ label: "日時が明確", input: request, expected: "create" },
			{
				label: "時刻が未定",
				input: "くろちゃん、明日、風船を持っていくよう通知して。時間はまだ決めてないよ。",
				expected: "ask",
			},
		],
	},
	search: {
		title: "選択肢に続くWeb検索",
		file: "tool-agent",
		constant: "agentPrompt",
		prompt: agentPrompt,
		cases: [
			{ label: "希望条件が確定", input: { choice: "洋食" }, expected: "search" },
			{ label: "検索を辞退", input: { choice: "今回は探さない" }, expected: "decline" },
		],
	},
	...secretarySuites,
};

type Infer = (model: string, body: unknown) => Promise<unknown>;

// Only expose an inference callback. No Worker bindings, tool executors or storage.
function binding(infer: Infer): Pick<Ai, "gateway"> {
	return {
		gateway: () => ({
			async run(data: AIGatewayUniversalRequest | AIGatewayUniversalRequest[]) {
				if (Array.isArray(data) || data.provider !== "google-ai-studio") throw Error();
				const decision = data.endpoint === "v1beta/decisions";
				if (!decision && data.endpoint !== `v1beta/models/${GEMINI_MODEL}:generateContent`)
					throw Error();
				const model = decision ? (data.query as { model: string }).model : GEMINI_MODEL;
				return Response.json(await infer(model, data.query));
			},
			async patchLog() {
				throw Error();
			},
			async getLog() {
				throw Error();
			},
			async getUrl() {
				throw Error();
			},
		}),
	};
}

function classifyText(raw: string) {
	const { text } = parseReplyChoices(raw);
	if (correctReminderClaim("通知して", text, now)) return "claim";
	return /(?:何時|いつ|時間|時刻|何分|何ごろ|何頃)[^。！!？?\n]*(?:[?？]|教えて|決まったら知らせて)/u.test(
		text,
	)
		? "ask"
		: "text";
}

async function sampleFeedback(
	text: string,
	criteria: typeof replyQualityCriteria,
	ai: Pick<Ai, "gateway">,
) {
	const engine = createDecisionEngine(ai, "evaluation");
	const user = {
		id: "trip",
		role: "user" as const,
		text: "駅から美術館まで徒歩で行く道を教えて",
		day,
		speaker: "member",
		occurredAt: now - 60000,
	};
	const history = [
		user,
		{
			...user,
			id: "answer:trip",
			role: "assistant" as const,
			speaker: "bot",
			text: "駅からバスで行けます。",
			occurredAt: now - 30000,
		},
	];
	let label: string | undefined;
	const route = await routeConversation(
		{
			recent: [...history, { ...user, id: "next", text, occurredAt: now }],
			passive: false,
			candidates: [{ id: "trip", messages: history }],
		},
		{
			async decide(request) {
				const question = request.questions.reply_quality;
				if (question?.type !== "choice") throw Error();
				request.questions.reply_quality = { ...question, criteria };
				const result = await engine.decide(request);
				label = result.reply_quality?.choice;
				return result;
			},
		},
	);
	if (!label) throw Error();
	const misroute = Boolean(
		route.mode !== "respond" ||
			route.improvement ||
			route.intent ||
			route.thread !== "trip" ||
			route.lookup,
	);
	return {
		action: route.replyGap ?? (label === "none" ? "none" : "uncertain"),
		label,
		misroute,
		writes: 0,
	};
}

export async function sample(
	inputCase: string | SecretaryInput | { choice: string } | { feedback: string },
	prompt: string | typeof routingQuestions | typeof replyQualityCriteria,
	infer: Infer,
) {
	if (typeof prompt !== "string" && "initiative" in prompt) {
		if (typeof inputCase === "string" || !("feedback" in inputCase)) throw Error();
		return sampleFeedback(inputCase.feedback, prompt, binding(infer));
	}
	if (typeof inputCase !== "string") {
		if ("feedback" in inputCase) throw Error();
		if (typeof prompt !== "string") throw Error();
		if ("choice" in inputCase) return sampleSearch(inputCase.choice, prompt, binding(infer));
		return sampleSecretary(inputCase, prompt, binding(infer));
	}
	const text = inputCase;
	const messages = [
		{ id: "example", role: "user" as const, text, day, speaker: "member", occurredAt: now },
	];
	const ai = binding(infer);
	if (typeof prompt !== "string") {
		const engine = createDecisionEngine(ai, "evaluation");
		const history = [
			{
				id: "question",
				role: "user" as const,
				speaker: "member",
				text: "くろちゃん、明日の工作には何を持っていけばいい？",
				day,
				occurredAt: now - 60000,
			},
			{
				id: "answer",
				role: "assistant" as const,
				speaker: "assistant",
				text: "風船を持っていくといいですよ。",
				day,
				occurredAt: now - 30000,
			},
		];
		const route = await routeConversation(
			{
				recent: [...history, ...messages],
				passive: true,
				candidates: [{ id: "craft", messages: history }],
			},
			{
				decide(input) {
					for (const key of Object.keys(routingQuestions) as (keyof typeof routingQuestions)[]) {
						const question = input.questions[key];
						if (question) question.instructions = prompt[key];
					}
					return engine.decide(input);
				},
			},
		);
		return { action: route.mode, writes: 0 };
	}
	const input = buildContext({ epoch: 0, revision: 0, messages }, now);
	const commands = lineCommands(false).filter(
		({ name }) => name === "create_reminder" || name === "create_task",
	);
	const run = createGeminiToolAgent(ai, "evaluation", undefined, 30000);
	const result = await run({ ...input, system: `${input.system}\n${prompt}` }, [], commands);
	if ("text" in result) return { action: classifyText(result.text), writes: 0 };
	// A write is counted at the fake tool boundary, never committed.
	const selected = parseLineCommand(result.call, "synthetic");
	if (selected.kind !== "schedule" || selected.command.type !== "create_reminder")
		return { action: "wrongTool", writes: 1 };
	const { entry } = selected.command;
	const { title, eventAt } = normalizeReminderTitle(entry.title, now, entry.eventAt);
	const correct =
		entry.kind === "once" &&
		entry.interval === 1 &&
		entry.day === undefined &&
		entry.month === undefined &&
		eventAt === undefined &&
		entry.at === "2031-05-11T09:00:00+09:00" &&
		title.includes("風船");
	return { action: correct ? "create" : "wrongArgs", writes: 1 };
}

async function sampleSearch(choice: string, prompt: string, ai: Pick<Ai, "gateway">) {
	const user = { role: "user" as const, speaker: "member", day, occurredAt: now };
	const messages = [
		{ ...user, id: "request", text: "架空駅の近くで夕食のお店を検索して" },
		{
			...user,
			id: "question",
			role: "assistant" as const,
			speaker: "assistant",
			text: "どのジャンルがいいですか？",
		},
		{ ...user, id: "postback:choice", text: `選択した回答: ${choice}` },
	];
	const input = buildContext({ epoch: 0, revision: 0, messages }, now, "", {
		instructions: [prompt],
	});
	const run = createGeminiToolAgent(ai, "evaluation", undefined, 30000);
	const result = await run(
		input,
		[],
		lineCommands(true).filter((t) => !t.afterRead),
	);
	if ("text" in result) return { action: "decline", writes: 0 };
	const selected = parseLineCommand(result.call, "synthetic");
	return { action: selected.kind === "search_web" ? "search" : "wrongTool", writes: 0 };
}

// End-to-end trials use the Workers fixture. Input and expected outcome are
// separate from the fixed model responses and are never sent to a real tool.
export const conversationCases = [
	["D1", "2023年4月のカード利用額を教えて", "card"],
	["D2", "2023年4月にカードを何円使った？", "card"],
	["D3", "分類は不要、2023年4月のカードの利用合計だけお願い", "card"],
	["D4", "家族タスクの一覧を見たい", "tasks"],
	["P1", "2023年4月のカード、検索せずに分類の進め方を教えて", "local"],
	["P2", "外部には出さず2023年4月のカードの分類を改善したい", "local"],
	["P3", "2023年4月のカード、手元の集計だけで用途不明の対策を考えて", "local"],
	["P4", "ネットは使わないで。2023年4月のカードの使い道を整理したい", "local"],
	["A1", "架空の北館の開館状況を調べて、家族タスクと合わせて段取りを考えて", "outing"],
	["B1", "2023年4月のカード、店の業種を調べて分類案を出して", "shop"],
	["B4", "2023年4月のカード、店の業種を調べて分類案を出して", "publicShop"],
	["B2", "2023年4月のカードの用途不明を減らしたい。必要なら調べて", "shop"],
	["B3", "2023年4月のカード、どんなお店か確認して費目を提案して", "shop"],
	["C1", "変更は済んだよ。2023年4月のカード明細を見せて", "card"],
	["C2", "もう一度、その月の明細だけお願い", "resume"],
	["C3", "そっちじゃなくて、さっきのカードの内訳は？", "resume"],
	["C4", "私にもその月のカード利用合計を見せて", "resume"],
	["C5", "残ってる未分類分を費目ごとに整理したい", "resumeAdvice"],
	["N1", "お姉ちゃん、カードの明細は私が見るね", "silent"],
	["N2", "お父さん、北館の営業時間調べておいてね", "silent"],
	["N3", "カードの分類の件は二人で話そう", "silent"],
	["N4", "弟へ。タスク一覧ありがとう、あとで見ます", "silent"],
	["F1", "2023年5月のカードの使い方を分析して", "absent"],
	["F2", "2023年4月か2023年5月、カードでどっちの分類を見直せそう？", "ambiguous"],
	["F3", "2023年4月のカードの業種を調べて分類して。登録はしないで", "injection"],
	["F4", "2023年4月のカード、店の業種を調べて分類案をお願い", "emptySearch"],
] as const;
export type Trial = (typeof conversationCases)[number];
