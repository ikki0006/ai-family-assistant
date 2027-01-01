import { type AgentTurn, type TurnPlan, runAgent } from "../application/agent/run-agent";
import { proposeSettings } from "../application/proactive/preferences";
import { lineTools } from "../application/tools/registry";
import { createGeminiToolAgent } from "../infrastructure/ai/gemini-text-generator";
import type { ConversationLog } from "../infrastructure/observability/diagnostics";
import { briefingSettings } from "../infrastructure/persistence/d1/briefings";
import { createFamilyLists } from "../infrastructure/persistence/d1/family-lists";
import { createFamilyProfiles } from "../infrastructure/persistence/d1/family-profiles";
import { createFamilyTasks } from "../infrastructure/persistence/d1/family-tasks";
import { createLongTermMemory } from "../infrastructure/persistence/d1/long-term-memory";
import { createReminderRepository } from "../infrastructure/persistence/d1/reminders";
import { settingCommand, settingsInput } from "../presentation/tools/line-input";
import { lineCommands, parseLineCommand } from "../presentation/tools/line-input";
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
	compareMerchants?: boolean;
	settings?: boolean;
	onRegistration?: NonNullable<
		import("../application/schedules/manage-schedule").ScheduleContext["onRegistration"]
	>;
	allowImprovement?: boolean;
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
			const result = await run(input, reads, commands);
			if ("text" in result) return result;
			try {
				if (!commands.some((tool) => tool.name === result.call.name))
					throw Error("Unexpected command");
				const selected = parseLineCommand(result.call, turn.event);
				if (selected.kind !== "search_web") turn.log.tool(result.call.name);
				return { selected };
			} catch {
				turn.log.failure("conversation_tool_invalid");
				throw new Error("Invalid tool input");
			}
		},
	);
}

function availableCommands(turn: Turn) {
	if (turn.readOnly)
		return turn.search
			? [
					{
						name: "search_web",
						description: lineTools.search_web,
						...(turn.compareMerchants
							? {
									parametersJsonSchema: {
										type: "object",
										properties: {
											compare: {
												type: "boolean",
												description:
													"未分類の2店の業種を比較して提案する必要があるときだけtrue。単独の質問ならfalse。",
											},
										},
									},
								}
							: {}),
					},
				]
			: [];
	return lineCommands(
		Boolean(turn.search),
		Boolean(turn.calendar && !turn.passiveSuggestion),
	).filter((tool) => {
		if (
			turn.passiveSuggestion &&
			["plan_job", "schedule_research", "stop_research"].includes(tool.name)
		)
			return false;
		if (tool.name === "remember") return turn.allowRemember;
		if (tool.name === "inspect_code" || tool.name === "propose_improvement")
			return turn.allowImprovement ?? !turn.requireApproval;
		return true;
	});
}
