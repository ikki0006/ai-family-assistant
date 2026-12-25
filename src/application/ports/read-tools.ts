export interface ReadTool {
	// Read in isolation, then allow a single text response with no further tools.
	answerOnly?: true;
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
