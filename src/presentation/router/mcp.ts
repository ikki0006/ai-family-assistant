import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { AuthenticateMcp, McpIdentity } from "../../application/ports/mcp-auth";

export interface McpDependencies {
	authenticate: AuthenticateMcp;
	resource: string;
	server: (identity: McpIdentity) => McpServer;
}
export async function handleMcp(request: Request, deps: McpDependencies): Promise<Response> {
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
		return new Response(null, { status: 401, headers: { "Cache-Control": "no-store" } });
	}
	const server = deps.server(identity);
	const transport = new WebStandardStreamableHTTPServerTransport({
		enableJsonResponse: true,
	});
	try {
		await server.connect(transport);
		const response = await transport.handleRequest(request);
		response.headers.set("Cache-Control", "no-store");
		return response;
	} catch {
		return Response.json({ error: "mcp_request_failed" }, { status: 500 });
	} finally {
		await server.close();
	}
}
