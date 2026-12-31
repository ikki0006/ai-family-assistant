import type { Route } from "../decisions/route-conversation";
import { scheduleHelp } from "../tools/registry";
import type { TurnPlan } from "./run-agent";

type Inquiry = Exclude<
	NonNullable<Route["intent"]>,
	"remember" | "once" | "read_link" | "preferences" | "leave_home"
>;
export async function directInquiry(
	intent: Inquiry,
	deps: {
		assets: (view: "spending" | "household") => Promise<TurnPlan | undefined>;
		memory: (() => Promise<string>) | undefined;
		search: boolean;
		calendar: boolean;
	},
): Promise<TurnPlan | undefined> {
	switch (intent) {
		case "spending":
		case "household":
			return deps.assets(intent);
		case "memories":
			return deps.memory ? { commit: deps.memory } : { answer: "今は記憶を確認できません。" };
		case "tools":
		case "schedule_tools":
			return { answer: scheduleHelp(intent === "tools", deps.search, deps.calendar) };
		default:
			return { operation: { action: "finance_preview", kind: intent } };
	}
}
