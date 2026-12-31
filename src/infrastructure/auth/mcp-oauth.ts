import type { JWTVerifyGetKey } from "jose";
import type { AuthenticateMcp } from "../../application/ports/mcp-auth";
import type { McpMember } from "../../core/mcp-members";
import { createAccessVerifier } from "./cloudflare-access";

interface McpAccessConfig {
	issuer: string;
	audience: string;
	members: readonly McpMember[];
}

export function createMcpAuthenticator(
	config: McpAccessConfig,
	key?: JWTVerifyGetKey,
): AuthenticateMcp {
	const members = new Map(config.members.map((member) => [member.email, member.line_user_id]));
	const verify = createAccessVerifier({ ...config, emails: [...members.keys()] }, key);
	return async (assertion) => {
		const { owner, email } = await verify(assertion);
		const lineUserId = members.get(email);
		return { owner, ...(lineUserId ? { lineUserId } : {}) };
	};
}
