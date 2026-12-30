import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AuthenticateMcp, McpIdentity } from "../../application/ports/mcp-auth";
import { FamilyTransport } from "../mcp/transport";

export interface McpDependencies {
	authenticate: AuthenticateMcp;
	resource: string;
	server: (identity: McpIdentity) => McpServer;
	observe?: (metrics: ReturnType<FamilyTransport["metrics"]>) => void;
}

export async function handleMcp(request: Request, deps: McpDependencies): Promise<Response> {
	const transport = new FamilyTransport();
	const response = await dispatch(request, deps, transport).catch(() =>
		Response.json({ error: "mcp_request_failed" }, { status: 500 }),
	);
	response.headers.set("Cache-Control", "no-store");
	deps.observe?.(transport.metrics(response.status));
	return response;
}

async function dispatch(request: Request, deps: McpDependencies, transport: FamilyTransport) {
	const origin = request.headers.get("origin");
	if (origin && origin !== new URL(deps.resource).origin)
		return new Response(null, { status: 403 });
	if (new URL(request.url).search) return new Response(null, { status: 400 });
	if (request.url !== deps.resource) return new Response(null, { status: 403 });
	const assertion = request.headers.get("Cf-Access-Jwt-Assertion");
	let identity: McpIdentity;
	try {
		if (!assertion) throw new Error("unauthorized");
		identity = await deps.authenticate(assertion);
	} catch {
		// Managed OAuth discovery and challenges belong to Access at the edge.
		return new Response(null, { status: 401 });
	}
	const server = deps.server(identity);
	try {
		await server.connect(transport);
		return await transport.handleRequest(request);
	} finally {
		await server.close();
	}
}
