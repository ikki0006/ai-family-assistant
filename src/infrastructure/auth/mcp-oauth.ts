import { type JWTVerifyGetKey, createRemoteJWKSet, jwtVerify } from "jose";
import type { AuthenticateMcp } from "../../application/ports/mcp-auth";

interface McpAccessConfig {
	issuer: string;
	audience: string;
	email: string;
}

export function createMcpAuthenticator(
	config: McpAccessConfig,
	key?: JWTVerifyGetKey,
): AuthenticateMcp {
	const keys =
		key ??
		createRemoteJWKSet(new URL("/cdn-cgi/access/certs", config.issuer), { timeoutDuration: 5000 });
	return async (assertion) => {
		const { payload } = await jwtVerify(assertion, keys, {
			issuer: config.issuer,
			audience: config.audience,
			algorithms: ["RS256"],
			requiredClaims: ["exp", "iat", "sub", "email"],
		});
		if (typeof payload.sub !== "string" || !payload.sub.trim() || payload.email !== config.email)
			throw new Error("unauthorized");
		return { owner: JSON.stringify([config.issuer, payload.sub]) };
	};
}
