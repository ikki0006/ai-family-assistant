import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import { schemaVersion } from "./contract";

const methods = [
	"initialize",
	"notifications/initialized",
	"tools/list",
	"tools/call",
	"ping",
] as const;
type Method = (typeof methods)[number] | "other";
type Outcome = "success" | "partial" | "tool_error" | "rpc_error";

// Observe decoded SDK messages. Never buffer a copy of the body or log arbitrary RPC fields.
export class FamilyTransport extends WebStandardStreamableHTTPServerTransport {
	private method: Method = "other";
	private outcome: Outcome = "success";
	private toolCount?: number;
	private readonly started = Date.now();
	constructor() {
		super({ enableJsonResponse: true });
		this.onmessage = (message) => {
			if ("method" in message) this.method = methods.find((m) => m === message.method) ?? "other";
		};
	}
	override async send(...args: Parameters<WebStandardStreamableHTTPServerTransport["send"]>) {
		this.observe(args[0]);
		await super.send(...args);
	}
	private observe(message: JSONRPCMessage) {
		if ("error" in message) this.outcome = "rpc_error";
		if (!("result" in message)) return;
		const result = message.result;
		if (this.method === "tools/list" && Array.isArray(result.tools))
			this.toolCount = result.tools.length;
		const data = result.structuredContent;
		if (result.isError === true) this.outcome = "tool_error";
		else if (data && typeof data === "object" && "status" in data && data.status === "partial")
			this.outcome = "partial";
	}
	metrics(httpStatus: number) {
		const outcome =
			httpStatus === 401 ? "auth_error" : httpStatus >= 400 ? "http_error" : this.outcome;
		return {
			method: this.method,
			httpStatus,
			outcome,
			toolCount: this.toolCount,
			schemaVersion,
			elapsedMs: Date.now() - this.started,
		};
	}
}
