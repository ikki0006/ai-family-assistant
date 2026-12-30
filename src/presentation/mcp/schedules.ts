import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { ScheduleCommand } from "../../application/ports/schedule-command";
import { type ScheduleTool, scheduleReads, scheduleTools } from "../../application/tools/registry";
import { options } from "./contract";

import { type WriteName, key, scheduleCommand, scheduleInputs } from "../tools/schedule-input";
function scheduleOptions(name: ScheduleTool) {
	const { description, effect } = scheduleTools[name];
	return options(description, effect);
}
export function registerSchedules(
	server: McpServer,
	run: (command: ScheduleCommand) => Promise<import("../../application/tools/result").ToolResult>,
	linked: boolean,
) {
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
			{ ...scheduleOptions(name as ScheduleTool), inputSchema: z.object({}).strict() },
			() => call(command),
		);
	}
	for (const name of Object.keys(scheduleInputs) as WriteName[]) {
		if (name === "complete_task" && !linked) continue;
		const inputSchema = z.strictObject({ ...scheduleInputs[name].shape, key });
		server.registerTool(name, { ...scheduleOptions(name), inputSchema }, ({ key, ...args }) =>
			call(scheduleCommand(name, args, key)),
		);
	}
}
