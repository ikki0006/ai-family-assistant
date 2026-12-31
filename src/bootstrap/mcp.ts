import type { ScheduleCommand } from "../application/ports/schedule-command";
import { familyCollections } from "../application/schedules/family-overview";
import { createMcpAuthenticator } from "../infrastructure/auth/mcp-oauth";
import { createBalanceRepository } from "../infrastructure/persistence/d1/balances";
import { createFamilyLists } from "../infrastructure/persistence/d1/family-lists";
import { registerBalanceTools } from "../presentation/mcp/assets";
import { familyServer } from "../presentation/mcp/contract";
import { registerFamilyTools } from "../presentation/mcp/family";
import { registerResearch } from "../presentation/mcp/jobs";
import { registerSchedules } from "../presentation/mcp/schedules";
import type { McpDependencies } from "../presentation/router/mcp";
import { collectionStore } from "./collection-check";
import { mcpMembers } from "./mcp-members";

export interface McpBindings {
	MCP_RESOURCE?: string;
	MCP_ACCESS_TEAM?: string;
	MCP_ACCESS_AUD?: string;
	MCP_ACCESS_EMAIL?: string;
	MCP_ACCESS_MEMBERS?: string;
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
			schedule(
				command: ScheduleCommand,
				actor: string,
			): Promise<import("../application/tools/result").ToolResult>;
		};
	};
}

async function scopedCommand(command: ScheduleCommand, owner: string): Promise<ScheduleCommand> {
	if (!("key" in command)) return command;
	const bytes = new TextEncoder().encode(JSON.stringify([owner, command.key]));
	const digest = await crypto.subtle.digest("SHA-256", bytes);
	const key = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join(
		"",
	);
	return { ...command, key };
}

export function createMcp(env: Dependencies): McpDependencies | undefined {
	const { DB: db, MCP_RESOURCE: resource, MCP_ACCESS_TEAM: team, MCP_ACCESS_AUD: audience } = env;
	if (audience === env.WEB_ACCESS_AUD) return;
	const access = mcpMembers(env);
	if (!db || !resource || !team || !audience || !access) return undefined;
	if (!/^[a-z0-9-]{1,63}$/.test(team) || !/^https:\/\/[a-z0-9.-]+\/mcp$/.test(resource))
		return undefined;
	const issuer = `https://${team}.cloudflareaccess.com`;
	const authenticate = createMcpAuthenticator({ audience, issuer, members: access.members });
	const group = env.LINE_ALLOWED_GROUP_ID?.trim();
	const conversations = env.CONVERSATIONS;
	if (!group || !/^C[0-9a-f]{32}$/.test(group) || !conversations) return undefined;
	return {
		resource,
		authenticate,
		observe: (metrics) => console.info(JSON.stringify({ event: "mcp_request", ...metrics })),
		server: ({ owner, lineUserId }) => {
			const server = familyServer();
			const agent = () => conversations.get(conversations.idFromName(group));
			registerSchedules(
				server,
				async (command) =>
					agent().schedule(
						access.legacy ? command : await scopedCommand(command, owner),
						lineUserId ?? "",
					),
				!!lineUserId,
			);
			registerResearch(server, async (command) => {
				const a = agent();
				if (!a.research) throw new Error("Unavailable");
				return a.research(command);
			});
			registerFamilyTools(server, {
				group,
				lists: createFamilyLists(db),
				garbage: () => familyCollections(collectionStore(db, group), Date.now()),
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
