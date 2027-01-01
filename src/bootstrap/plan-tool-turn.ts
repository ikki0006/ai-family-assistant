import { type AgentTurn, type TurnPlan, runAgent } from "../application/agent/run-agent";
import { proposeSettings } from "../application/proactive/preferences";
import { combinedPrompt } from "../application/prompts/tool-agent";
import { createGeminiToolAgent } from "../infrastructure/ai/gemini-text-generator";
import type { ConversationLog } from "../infrastructure/observability/diagnostics";
import { briefingSettings } from "../infrastructure/persistence/d1/briefings";
import { createFamilyLists } from "../infrastructure/persistence/d1/family-lists";
import { createFamilyProfiles } from "../infrastructure/persistence/d1/family-profiles";
import { createFamilyTasks } from "../infrastructure/persistence/d1/family-tasks";
import { createLongTermMemory } from "../infrastructure/persistence/d1/long-term-memory";
import { createReminderRepository } from "../infrastructure/persistence/d1/reminders";
import { settingCommand, settingsInput } from "../presentation/tools/line-input";
import { lineCommands, lookup, parseLineCommand } from "../presentation/tools/line-input";
import { collectionStore } from "./collection-check";

export function scheduleRepositories(db: D1Database) {
	return {
		tasks: createFamilyTasks(db),
		profiles: createFamilyProfiles(db),
		reminders: createReminderRepository(db),
	};
}
async function settingsPlan(
	turn: Turn,
	run: ReturnType<typeof createGeminiToolAgent>,
): Promise<TurnPlan> {
	const result = await run(turn.input, [], [settingCommand]);
	const parsed = "call" in result ? settingsInput(result.call) : undefined;
	if (!parsed || turn.latest.speaker === "unknown")
		return {
			answer: "毎日のまとめの時刻や天気の地域など、変更したい項目と内容を教えてください。",
			question: true,
		};
	const { collectionOnly, ...values } = parsed;
	const patch: import("../application/ports/briefings").SettingsPatch = Object.fromEntries(
		Object.entries(values).filter(([, value]) => value !== undefined),
	);
	if (collectionOnly)
		return { answer: "ごみだけの時刻変更はできません。朝と夜のまとめ全体の設定はそのままです。" };
	if (!Object.keys(patch).length)
		return { answer: "変更内容を確認できませんでした。時刻は5分単位で指定できます。" };
	turn.log.tool(settingCommand.name);
	return proposeSettings(await briefingSettings(turn.db, turn.group).load(), turn.latest.id, patch);
}
interface Turn extends AgentTurn {
	monthly?: boolean;
	settings?: boolean;
	onRegistration?: NonNullable<
		import("../application/schedules/manage-schedule").ScheduleContext["onRegistration"]
	>;
	allowImprovement?: boolean;
	localOnly?: boolean;
	passiveSuggestion?: boolean;
	log: ConversationLog;
	ai: Pick<Ai, "gateway">;
	gateway: string;
	db: D1Database;
	deadline: number;
}
export async function planToolTurn(turn: Turn): Promise<TurnPlan> {
	const { db } = turn;
	const run = createGeminiToolAgent(
		turn.ai,
		turn.gateway,
		turn.log,
		Math.max(1, turn.deadline - Date.now()),
	);
	if (turn.settings) return settingsPlan(turn, run);
	return runAgent(
		{
			...turn,
			diagnostic: turn.log,
			finishRead: async (input) => {
				if (Date.now() >= turn.deadline) throw Error("Read deadline");
				const finish = createGeminiToolAgent(
					turn.ai,
					turn.gateway,
					turn.log,
					turn.deadline - Date.now(),
				);
				const result = await finish(input, [], []);
				if (!("text" in result)) throw Error("Unexpected command");
				return result.text;
			},
		},
		{
			...scheduleRepositories(db),
			...(turn.onRegistration ? { onRegistration: turn.onRegistration } : {}),
			lists: createFamilyLists(db),
			garbage: collectionStore(db, turn.group),
			memory: createLongTermMemory(db),
		},
		async (input, reads) => {
			const commands = availableCommands(turn);
			turn.log.trace.web = commands.some((c) => c.name === "search_web") ? "offered" : "absent";
			const request = canCombine(turn)
				? { ...input, system: [input.system, combinedPrompt].join("\n") }
				: input;
			const result = await run(request, reads, commands);
			if ("text" in result) return result;
			try {
				if (!commands.some((tool) => tool.name === result.call.name))
					throw Error("Unexpected command");
				return parseSelection(turn, result.call);
			} catch {
				turn.log.failure("conversation_tool_invalid");
				throw new Error("Invalid tool input");
			}
		},
	);
}

function parseSelection(turn: Turn, call: import("../application/ports/read-tools").ToolCall) {
	if (turn.monthly && call.name === "search_web" && Object.keys(call.args).length)
		throw Error("Unexpected search arguments");
	const { lookup: query, ...args } = call.args;
	const selected = parseLineCommand({ name: call.name, args }, turn.event);
	if (query !== undefined && (!canCombine(turn) || !isAddition(selected)))
		throw Error("Unexpected combined lookup");
	if (selected.kind !== "search_web") turn.log.tool(call.name);
	return query === undefined ? { selected } : { selected, lookup: lookup.parse(query) };
}
function canCombine(turn: Turn) {
	return (
		!!turn.search && !turn.localOnly && !turn.monthly && !turn.readOnly && !turn.passiveSuggestion
	);
}
function isAddition(value: ReturnType<typeof parseLineCommand>) {
	if (value.kind === "collection") return value.action.op === "add" || value.action.op === "create";
	return (
		value.kind === "schedule" && ["create_task", "create_reminder"].includes(value.command.type)
	);
}

function availableCommands(turn: Turn) {
	const search = !turn.localOnly && Boolean(turn.search);
	const calendar = !turn.readOnly && !turn.passiveSuggestion && Boolean(turn.calendar);
	const commands = lineCommands(search, calendar, canCombine(turn)).filter(({ name }) => {
		if (name === "inspect_code") return !turn.passiveSuggestion && !turn.localOnly;
		if (turn.readOnly) return name === "search_web";
		if (turn.passiveSuggestion && ["plan_job", "schedule_research", "stop_research"].includes(name))
			return false;
		if (name === "remember") return turn.allowRemember;
		if (name === "propose_improvement")
			return !turn.localOnly && (turn.allowImprovement ?? !turn.requireApproval);
		return true;
	});
	const web = commands.find((tool) => tool.name === "search_web");
	if (!web) return commands;
	if (turn.monthly) {
		// The selection step resolves all candidates from the current read.
		// Only that step can authorize a public name. Never accept free-form queries.
		web.singleLookup = true;
		web.description =
			"現在の集計から、判断に必要な公開情報をまとめて確認。対象が複数でも引数なしの {} で単独で1回だけ呼ぶ。店名・検索語は指定しない。";
		web.parametersJsonSchema = { type: "object", properties: {}, additionalProperties: false };
	} else
		web.parametersJsonSchema = {
			type: "object",
			additionalProperties: false,
			properties: {
				forecastArea: {
					type: "boolean",
					description: "指定地域なしの予報のみtrue。施設調査と併用不可。",
				},
				subject: {
					type: "string",
					description:
						"依頼や記憶の候補から優先する公開施設・行事名1件。記憶との照合は自動。個人名・住所・私称禁止。",
				},
				availability: {
					type: "object",
					description: "空き時間の照会期間（日本時間）。外部送信なし。",
					properties: {
						start: { type: "string", description: "YYYY-MM-DD" },
						days: { type: "integer", minimum: 1, maximum: 31 },
					},
					required: ["start", "days"],
					additionalProperties: false,
				},
			},
		};
	return commands;
}
