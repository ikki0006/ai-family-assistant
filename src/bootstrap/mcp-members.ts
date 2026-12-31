import { type McpMember, accessEmail, lineUserId, parseMcpMembers } from "../core/mcp-members";

export function mcpMembers(env: {
	MCP_ACCESS_MEMBERS?: string;
	MCP_ACCESS_EMAIL?: string;
	MCP_LINE_USER_ID?: string;
}): { members: McpMember[]; legacy: boolean } | undefined {
	// During the rollout, an absent setting or the explicit legacy marker keeps the single owner.
	if (env.MCP_ACCESS_MEMBERS === undefined || env.MCP_ACCESS_MEMBERS === "legacy") {
		if (!accessEmail(env.MCP_ACCESS_EMAIL)) return;
		const member = { email: env.MCP_ACCESS_EMAIL };
		return {
			members: [
				lineUserId(env.MCP_LINE_USER_ID)
					? { ...member, line_user_id: env.MCP_LINE_USER_ID }
					: member,
			],
			legacy: true,
		};
	}
	try {
		const members = parseMcpMembers(JSON.parse(env.MCP_ACCESS_MEMBERS));
		if (members) return { members, legacy: false };
	} catch {
		// A configured but malformed list must not silently re-enable the former owner.
	}
}
