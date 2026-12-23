import { describeRecurrence } from "../../domain/reminders/recurrence";
import type { ConversationMessage, GenerationInput } from "../conversation/conversation";
import { parseReplyChoices } from "../conversation/reply-choices";
import type { SourceConsultation } from "../improvements/consult-source";
import { type ListAction, parseListAction } from "../lists/manage-lists";
import type { ConfirmedChange } from "../ports/quick-reply";
import type { ReadTool } from "../ports/read-tools";
import { agentPrompt } from "../prompts/tool-agent";
import { type ScheduleCommand, manageSchedule } from "../schedules/manage-schedule";
import { type Repositories, lineInventory } from "./line-tools";

export type ConversationOperation =
	| { action: "confirm_change"; question: string; change: ConfirmedChange }
	| SourceConsultation
	| { action: "collection"; collection: ListAction };
export type Selection =
	| { kind: "schedule"; command: ScheduleCommand }
	| { kind: "collection"; action: unknown }
	| { kind: "remember"; text: string }
	| { kind: "search_web" | "inspect_code" | "propose_improvement" };
export interface TurnPlan {
	answer?: string;
	choices?: string[];
	operation?: ConversationOperation;
	listVersion?: number;
	commit?: () => Promise<string>;
}
export interface AgentTurn {
	group: string;
	latest: ConversationMessage;
	event: string;
	input: GenerationInput;
	historyTools?: ReadTool[];

	search?: () => Promise<string>;
	consult: (propose: boolean) => Promise<SourceConsultation>;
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
	const result = await select({ ...input, system: `${input.system}\n${agentPrompt}` }, [
		...inventory.reads,
		...(turn.historyTools ?? []),
	]);
	if ("text" in result) return answer(result.text);
	const { selected } = result;
	switch (selected.kind) {
		case "schedule": {
			const { command } = selected;
			const confirmation = scheduleConfirmation(command, inventory.validate(command));
			if (confirmation) return confirmation;
			return { commit: () => manageSchedule({ ...ctx, now: Date.now() }, command) };
		}
		case "collection": {
			return collectionPlan(selected.action, inventory);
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

function confirmChange(question: string, change: ConfirmedChange): TurnPlan {
	return { operation: { action: "confirm_change", question, change } };
}

function scheduleConfirmation(command: ScheduleCommand, title: string | undefined) {
	if (
		(command.type === "change_task" || command.type === "change_reminder") &&
		command.op === "delete"
	) {
		const label = command.type === "change_task" ? "タスク" : "リマインダー";
		return confirmChange(`${label}「${title}」を削除しますか？`, { type: "schedule", command });
	}
	if (command.type === "update_reminder") {
		return confirmChange(
			`リマインダー「${title}」を「${command.entry.title}」（${command.entry.at.slice(0, 16).replace("T", " ")} 日本時間、${describeRecurrence(command.entry)}）に変更しますか？`,
			{ type: "schedule", command },
		);
	}
}
function collectionPlan(action: unknown, inventory: ReturnType<typeof lineInventory>): TurnPlan {
	const collection = parseListAction(action);
	const { version, list } = inventory.listTarget(collection);
	if (list && ["remove", "edit", "rename"].includes(collection.op)) {
		const item =
			collection.op === "rename" ? undefined : list.items.find((i) => i.id === collection.itemId);
		const target = item ? `「${list.name}」の「${item.text}」` : `リスト「${list.name}」`;
		const changes =
			collection.op === "rename"
				? collection.name
				: [
						collection.text,
						collection.note === undefined ? undefined : `メモ：${collection.note || "（消去）"}`,
					]
						.filter(Boolean)
						.join(" / ");
		const question =
			collection.op === "remove"
				? `${target}を削除しますか？`
				: `${target}を変更しますか？\n${changes || "変更内容の指定なし"}`;
		return confirmChange(question, { type: "item", collection, version });
	}
	return { operation: { action: "collection", collection }, listVersion: version };
}
