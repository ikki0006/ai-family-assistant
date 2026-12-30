import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

export const schemaVersion = "1.1.0";

export function familyServer() {
	return new McpServer({ name: "ai-family-assistant", version: schemaVersion });
}

export function options(
	description: string,
	effect: "read" | "write" | "destructive" = "read",
	openWorldHint = false,
) {
	return {
		description,
		annotations: {
			readOnlyHint: effect === "read",
			destructiveHint: effect === "destructive",
			openWorldHint,
		},
		_meta: { securitySchemes: [{ type: "oauth2" }] },
	};
}
