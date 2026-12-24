import type { JWTVerifyGetKey } from "jose";
import type { AuthenticateMcp } from "../../application/ports/mcp-auth";
import { createAccessVerifier } from "./cloudflare-access";

interface McpAccessConfig {
	issuer: string;
	audience: string;
	email: string;
}

export function createMcpAuthenticator(
	config: McpAccessConfig,
	key?: JWTVerifyGetKey,
): AuthenticateMcp {
	return createAccessVerifier({ ...config, emails: [config.email] }, key);
}
