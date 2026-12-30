// Business decisions are distinct from transport errors. LINE renders text, MCP also exposes the outcome.
export type ToolCode = "invalid" | "not_found" | "stale" | "conflict" | "limit" | "unresolved";
export type ToolResult =
	| { ok: true; text: string; data?: unknown }
	| { ok: false; code: ToolCode; text: string };
export function success(text: string): ToolResult {
	return { ok: true, text };
}
export function rejected(text: string, code: ToolCode = "invalid"): ToolResult {
	return { ok: false, code, text };
}
