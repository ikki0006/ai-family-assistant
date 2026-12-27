import type { ScheduleCommand } from "../application/schedules/manage-schedule";
import { createMcpAuthenticator } from "../infrastructure/auth/mcp-oauth";
import { createBalanceRepository } from "../infrastructure/persistence/d1/balances";
import { registerBalanceTools } from "../presentation/router/balance-mcp";
import type { McpDependencies } from "../presentation/router/mcp";
import { scheduleServer } from "../presentation/router/schedule-mcp";

export interface McpBindings {
	MCP_RESOURCE?: string;
	MCP_ACCESS_TEAM?: string;
	MCP_ACCESS_AUD?: string;
	MCP_ACCESS_EMAIL?: string;

	MCP_MODE?: string;
	MCP_ALLOW_WRITE?: string;
	MCP_LINE_USER_ID?: string;
}
interface Dependencies extends McpBindings {
	WEB_ACCESS_AUD?: string;
	DB?: D1Database;
	LINE_ALLOWED_GROUP_ID?: string;
	CONVERSATIONS?: {
		idFromName(name: string): DurableObjectId;
		get(id: DurableObjectId): {
			research?: import("../application/ports/research").ResearchHandler;
			schedule(command: ScheduleCommand): Promise<string>;
		};
	};
}

export function familyMode(mode?: string) {
	return mode === "family" || mode === "schedules";
}
export function createMcp(env: Dependencies): McpDependencies | undefined {
	const {
		DB: db,
		MCP_RESOURCE: resource,
		MCP_ACCESS_TEAM: team,
		MCP_ACCESS_AUD: audience,
		MCP_ACCESS_EMAIL: email,
	} = env;
	if (audience === env.WEB_ACCESS_AUD) return;
	if (!db || !resource || !team || !audience || !email) return undefined;
	if (!/^[a-z0-9-]{1,63}$/.test(team) || !/^https:\/\/[a-z0-9.-]+\/mcp$/.test(resource))
		return undefined;
	const issuer = `https://${team}.cloudflareaccess.com`;
	const authenticate = createMcpAuthenticator({ audience, issuer, email });
	const write = env.MCP_ALLOW_WRITE === "true";
	const group = env.LINE_ALLOWED_GROUP_ID?.trim();
	const conversations = env.CONVERSATIONS;
	if (!familyMode(env.MCP_MODE) || !group || !/^C[0-9a-f]{32}$/.test(group) || !conversations)
		return undefined;
	const linked = /^U[0-9a-f]{32}$/.test(env.MCP_LINE_USER_ID ?? "");
	return {
		resource,
		authenticate,
		server: ({ owner }) => {
			const server = scheduleServer(
				(command) => conversations.get(conversations.idFromName(group)).schedule(command),
				write,
				linked,
				async (command) => {
					const agent = conversations.get(conversations.idFromName(group));
					if (!agent.research) throw new Error("Unavailable");
					return agent.research(command);
				},
			);
			// Existing schedule-only installations must opt into sharing financial tools.
			if (env.MCP_MODE !== "family") return server;
			return registerBalanceTools(server, createBalanceRepository(db, group), owner, write);
		},
	};
}
