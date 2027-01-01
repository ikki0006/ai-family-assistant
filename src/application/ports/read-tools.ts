export interface ReadTool {
	// History is context. It need not close an otherwise empty lookup.
	history?: true;
	// After exposing this source, allow only a text response with no further tools.
	// "direct" returns trusted application text without sending it to the model.
	answerOnly?: true | "direct";
	// A terminal read can return guidance instead of a source. Do not count
	// that guidance as an observed fact or use it to substantiate a reply.
	// Only a fixed, source-free miss may permit one more local read.
	unavailable?(output: string): "retry" | "stop" | undefined;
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
export type AgentResult = { text: string } | { call: ToolCall };
