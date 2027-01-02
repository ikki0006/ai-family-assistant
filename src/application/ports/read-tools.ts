export interface ReadTool {
	// After this batch of family reads, allow a single text response with no further tools.
	// "direct" returns trusted application text without sending it to the model.
	answerOnly?: true | "direct";
	// The same local read can be supplied as a typed argument of a public lookup.
	lookupArgument?: "availability";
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
	// Only for a read whose complete candidate set is already determined by the server.
	singleLookup?: true;
}
export interface ToolCall {
	name: string;
	args: Record<string, unknown>;
}
export type AgentResult = { text: string } | { call: ToolCall; lookup?: ToolCall };
