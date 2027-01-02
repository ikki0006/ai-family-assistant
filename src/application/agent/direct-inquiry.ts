import type { ConversationMessage } from "../conversation/conversation";
import type { TurnDecision } from "../decisions/route-conversation";
import { relevantMemories } from "../memory/memory-commands";
import type { MemoryFact } from "../ports/long-term-memory";
import { scheduleHelp } from "../tools/registry";
import type { TurnPlan } from "./run-agent";

type Inquiry = Exclude<
	NonNullable<TurnDecision["intent"]>,
	"remember" | "once" | "read_link" | "preferences" | "leave_home"
>;
export async function directInquiry(
	intent: Inquiry,
	deps: {
		assets: (view: "spending" | "household") => Promise<TurnPlan | undefined>;
		memory: (() => Promise<string>) | undefined;
		forget?: (() => Promise<TurnPlan>) | undefined;
		search: boolean;
		calendar: boolean;
	},
): Promise<TurnPlan | undefined> {
	switch (intent) {
		case "spending":
		case "household":
			return deps.assets(intent);
		case "forget":
			return deps.forget ? deps.forget() : { answer: "今は記憶を確認できません。" };
		case "memories":
			return deps.memory ? { read: deps.memory } : { answer: "今は記憶を確認できません。" };
		case "tools":
		case "schedule_tools":
			return { answer: scheduleHelp(intent === "tools", deps.search, deps.calendar) };
		default:
			return { operation: { action: "finance_preview", kind: intent } };
	}
}

export function proposeRemoval(
	facts: MemoryFact[],
	latest: ConversationMessage,
	now: number,
): TurnPlan {
	const matches = relevantMemories(facts, latest.text, latest.speaker, now);
	const fact = matches.length === 1 ? matches[0] : undefined;
	if (!fact)
		return {
			answer:
				"削除する記憶を一つに絞れませんでした。記憶一覧で確認し、「記憶削除 ID」と送ってください。",
		};
	return { operation: { action: "confirm_erase", target: removalTarget(fact, latest.id) } };
}
export function removalTarget(fact: MemoryFact, source: string) {
	return {
		id: fact.id,
		source,
		updatedAt: fact.updatedAt,
		text: fact.text,
		personal: fact.subject !== "family",
	};
}
