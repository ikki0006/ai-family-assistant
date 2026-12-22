import type { ConversationMessage, GenerationInput } from "../conversation/conversation";
import { parseReplyChoices } from "../conversation/reply-choices";
import { parseListAction } from "../lists/manage-lists";
import type { ReadTool } from "../ports/read-tools";
import { agentPrompt } from "../prompts/tool-agent";
import type { ReminderAction } from "../reminders/manage-reminders";
import { type ScheduleCommand, manageSchedule } from "../schedules/manage-schedule";
import { type Repositories, lineInventory } from "./line-tools";
export type Selection =
	| { kind: "schedule"; command: ScheduleCommand }
	| { kind: "collection"; action: unknown }
	| { kind: "remember"; text: string }
	| { kind: "search_web" | "inspect_code" | "propose_improvement" };
export interface TurnPlan {
	answer?: string;
	choices?: string[];
	operation?: ReminderAction;
	listVersion?: number;
	commit?: () => Promise<string>;
}
export interface AgentTurn {
	group: string;
	latest: ConversationMessage;
	event: string;
	input: GenerationInput;

	search?: () => Promise<string>;
	consult: (propose: boolean) => Promise<ReminderAction>;
	remember: (text: string) => Promise<string | null>;
}

export async function runAgent(
	turn: AgentTurn,
	repos: Omit<Repositories, "group" | "actor" | "channel" | "now">,
	select: (
		input: GenerationInput,
		reads: ReadTool[],
	) => Promise<{ text: string } | { selected: Selection }>,
): Promise<TurnPlan> {
	const { group, latest, input } = turn;
	const ctx = {
		...repos,
		group,
		actor: latest.speaker === "unknown" ? "" : latest.speaker,
		channel: "line" as const,
		now: Date.now(),
	};
	const inventory = lineInventory(ctx, latest.text);
	const result = await select(
		{ ...input, system: `${input.system}\n${agentPrompt}` },
		inventory.reads,
	);
	if ("text" in result) return answer(result.text);
	const { selected } = result;
	switch (selected.kind) {
		case "schedule": {
			const { command } = selected;
			inventory.validate(command);
			return { commit: () => manageSchedule({ ...ctx, now: Date.now() }, command) };
		}
		case "collection": {
			const collection = parseListAction(selected.action);
			return {
				operation: { action: "collection", collection },
				listVersion: inventory.listVersion(collection),
			};
		}
		case "remember": {
			const { text } = selected;
			if (
				!latest.text.includes(text) ||
				!/(?:覚えて|記憶して|記憶に残して)(?:おいて|て)?(?:ください|ほしい|ね|よ)?[！!。\s]*$/.test(
					latest.text,
				)
			)
				return { answer: "覚える内容を「覚えて: 内容」の形で教えてください。" };
			return { commit: async () => (await turn.remember(text)) ?? "記憶を保存できませんでした。" };
		}
		case "search_web":
			return answer((await turn.search?.()) ?? "検索は現在利用できません。");
		default:
			return { operation: await turn.consult(selected.kind === "propose_improvement") };
	}
}
function answer(raw: string) {
	const { text, choices } = parseReplyChoices(raw);
	return { answer: text, choices };
}
