export type DecisionQuestion =
	| { type: "noul"; instructions: string }
	| { type: "choice"; instructions: string; criteria: Record<string, string> };
export interface DecisionRequest {
	input: string;
	questions: Record<
		"directed_to_bot" | "should_participate" | "schedule_read" | "thread",
		DecisionQuestion
	>;
}
export interface DecisionEngine {
	decide(request: DecisionRequest): Promise<{
		directed_to_bot: { noul: number; confidence: number };
		should_participate: { noul: number; confidence: number };
		schedule_read: { noul: number; confidence: number };
		thread: { choice: string; confidence: number };
	}>;
}
