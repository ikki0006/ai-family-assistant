import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { ScheduleCommand } from "../../application/schedules/manage-schedule";
import { type ScheduleTool, scheduleReads, scheduleTools } from "../../application/tools/registry";
import { registerResearch } from "./research-mcp";

import { type WriteName, key, scheduleCommand, scheduleInputs } from "../tools/schedule-input";
function options(name: ScheduleTool) {
	const { description, effect } = scheduleTools[name];
	return {
		description,
		annotations: {
			readOnlyHint: effect === "read",
			destructiveHint: effect === "destructive",
			openWorldHint: false,
		},
		_meta: { securitySchemes: [{ type: "oauth2" }] },
	};
}
export function scheduleServer(
	run: (command: ScheduleCommand) => Promise<import("../../application/tools/result").ToolResult>,
	linked: boolean,
	research?: import("../../application/ports/research").ResearchHandler,
) {
	const server = new McpServer({ name: "family-schedules", version: "1.0.0" });
	async function call(command: ScheduleCommand) {
		try {
			const outcome = await run(command);
			return {
				structuredContent: outcome,
				content: [{ type: "text" as const, text: outcome.text }],
			};
		} catch {
			return {
				isError: true,
				content: [
					{ type: "text" as const, text: "予定を確認できませんでした。一覧を確認してください。" },
				],
			};
		}
	}
	for (const { name, command } of scheduleReads()) {
		server.registerTool(
			name,
			{ ...options(name as ScheduleTool), inputSchema: z.object({}).strict() },
			() => call(command),
		);
	}
	for (const name of Object.keys(scheduleInputs) as WriteName[]) {
		if (name === "complete_task" && !linked) continue;
		const inputSchema = z.strictObject({ ...scheduleInputs[name].shape, key });
		server.registerTool(name, { ...options(name), inputSchema }, ({ key, ...args }) =>
			call(scheduleCommand(name, args, key)),
		);
	}
	if (research) registerResearch(server, research);
	return server;
}
