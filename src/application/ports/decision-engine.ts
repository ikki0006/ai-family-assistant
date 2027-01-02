export type DecisionQuestion =
	| { type: "noul"; instructions: string }
	| { type: "choice"; instructions: string; criteria: Record<string, string> };
export interface DecisionRequest {
	input: string;
	questions: {
		thread: DecisionQuestion;
		schedule_read?: DecisionQuestion;
		needs_history?: DecisionQuestion;
		directed_to_bot?: DecisionQuestion;
		should_participate?: DecisionQuestion;
		reply_quality?: DecisionQuestion;
		relation?: DecisionQuestion;
		intent?: DecisionQuestion;
		external?: DecisionQuestion;
		evidence?: DecisionQuestion;
		should_propose_job?: DecisionQuestion;
		improvement_request?: DecisionQuestion;
	};
}
export interface DecisionEngine {
	decide(request: DecisionRequest): Promise<{
		directed_to_bot: {
			noul: number;
			confidence: number;
			choice?: "assistant" | "family" | "unclear";
		};
		should_participate: { noul: number; confidence: number };
		improvement_request?: undefined | { noul: number; confidence: number };
		should_propose_job?: undefined | { noul: number; confidence: number };
		needs_history?: undefined | { noul: number; confidence: number };
		reply_quality?: undefined | { choice: string; confidence: number };
		relation?: undefined | { choice: string; confidence: number };
		external?: { choice: string; confidence: number } | undefined;
		evidence?: undefined | { choice: string; confidence: number };
		intent?: undefined | { choice: string; confidence: number };
		schedule_read: { noul: number; confidence: number };
		thread: { choice: string; confidence: number };
	}>;
}
