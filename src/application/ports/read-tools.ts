export interface ReadTool {
	afterHistory?: ReadTool & { answerOnly: "direct" };
	// Read in isolation, then allow a single text response with no further tools.
	// "direct" returns trusted application text without sending it to the model.
	answerOnly?: true | "direct";
	name: string;
	description: string;
	parametersJsonSchema?: Record<string, unknown>;
	read(args?: Record<string, unknown>): Promise<string>;
}

export interface CommandTool {
	name: string;
	description: string;
	parametersJsonSchema?: Record<string, unknown>;
	afterRead?: string;
}
export interface ToolCall {
	name: string;
	args: Record<string, unknown>;
}
export type AgentResult = { text: string } | { call: ToolCall };
