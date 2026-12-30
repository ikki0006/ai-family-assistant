import type { ScheduleCommand } from "../application/ports/schedule-command";
import { familyCollections } from "../application/schedules/family-overview";
import { createMcpAuthenticator } from "../infrastructure/auth/mcp-oauth";
import { createBalanceRepository } from "../infrastructure/persistence/d1/balances";
import { createFamilyLists } from "../infrastructure/persistence/d1/family-lists";
import { createGarbageScheduleStore } from "../infrastructure/persistence/d1/garbage-schedule";
import { registerBalanceTools } from "../presentation/mcp/assets";
import { familyServer } from "../presentation/mcp/contract";
import { registerFamilyTools } from "../presentation/mcp/family";
import { registerResearch } from "../presentation/mcp/jobs";
import { registerSchedules } from "../presentation/mcp/schedules";
import type { McpDependencies } from "../presentation/router/mcp";

export interface McpBindings {
	MCP_RESOURCE?: string;
	MCP_ACCESS_TEAM?: string;
	MCP_ACCESS_AUD?: string;
	MCP_ACCESS_EMAIL?: string;
	MCP_LINE_USER_ID?: string;
}

interface Dependencies extends McpBindings {
	WEB_ACCESS_AUD?: string;
	DB?: D1Database;
	LINE_ALLOWED_GROUP_ID?: string;
	CONVERSATIONS?: {
		idFromName(name: string): DurableObjectId;
		get(id: DurableObjectId): {
			webJobs?: import("../presentation/router/web").WebDependencies["webJobs"];
			webSpaces?: import("../presentation/router/web").WebDependencies["webSpaces"];
			research?: import("../application/ports/research").ResearchHandler;
			schedule(command: ScheduleCommand): Promise<import("../application/tools/result").ToolResult>;
		};
	};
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
	const group = env.LINE_ALLOWED_GROUP_ID?.trim();
	const conversations = env.CONVERSATIONS;
	if (!group || !/^C[0-9a-f]{32}$/.test(group) || !conversations) return undefined;
	const linked = /^U[0-9a-f]{32}$/.test(env.MCP_LINE_USER_ID ?? "");
	return {
		resource,
		authenticate,
		observe: (metrics) => console.info(JSON.stringify({ event: "mcp_request", ...metrics })),
		server: ({ owner }) => {
			const server = familyServer();
			const agent = () => conversations.get(conversations.idFromName(group));
			registerSchedules(server, (command) => agent().schedule(command), linked);
			registerResearch(server, async (command) => {
				const a = agent();
				if (!a.research) throw new Error("Unavailable");
				return a.research(command);
			});
			registerFamilyTools(server, {
				group,
				lists: createFamilyLists(db),
				garbage: () => familyCollections(createGarbageScheduleStore(db), Date.now()),
				spaces: async (query) => {
					const a = agent();
					if (!a.webSpaces) throw Error("Unavailable");
					return a.webSpaces(query);
				},
				jobs: async (query) => {
					const a = agent();
					if (!a.webJobs) throw Error("Unavailable");
					return a.webJobs(query);
				},
			});
			return registerBalanceTools(server, createBalanceRepository(db, group), owner, group);
		},
	};
}
