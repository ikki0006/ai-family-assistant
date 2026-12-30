import { type AgentTurn, type TurnPlan, runAgent } from "../application/agent/run-agent";
import { createGeminiToolAgent } from "../infrastructure/ai/gemini-text-generator";
import type { ConversationLog } from "../infrastructure/observability/diagnostics";
import { createFamilyLists } from "../infrastructure/persistence/d1/family-lists";
import { createFamilyProfiles } from "../infrastructure/persistence/d1/family-profiles";
import { createFamilyTasks } from "../infrastructure/persistence/d1/family-tasks";
import { createGarbageScheduleStore } from "../infrastructure/persistence/d1/garbage-schedule";
import { createLongTermMemory } from "../infrastructure/persistence/d1/long-term-memory";
import { createReminderRepository } from "../infrastructure/persistence/d1/reminders";
import { lineCommands, parseLineCommand } from "../presentation/tools/line-input";

export function scheduleRepositories(db: D1Database) {
	return {
		tasks: createFamilyTasks(db),
		profiles: createFamilyProfiles(db),
		reminders: createReminderRepository(db),
	};
}
interface Turn extends AgentTurn {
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
	return runAgent(
		turn,
		{
			...scheduleRepositories(db),
			...(turn.onRegistration ? { onRegistration: turn.onRegistration } : {}),
			lists: createFamilyLists(db),
			garbage: createGarbageScheduleStore(db),
			memory: createLongTermMemory(db),
		},
		async (input, reads) => {
			const commands = lineCommands(
				Boolean(turn.search),
				Boolean(turn.calendar && !turn.passiveSuggestion),
			).filter((tool) => {
				if (
					turn.passiveSuggestion &&
					["plan_job", "schedule_research", "stop_research"].includes(tool.name)
				)
					return false;
				if (tool.name === "remember") return turn.allowRemember && !turn.requireApproval;
				if (tool.name === "inspect_code" || tool.name === "propose_improvement")
					return turn.allowImprovement ?? !turn.requireApproval;
				return true;
			});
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
