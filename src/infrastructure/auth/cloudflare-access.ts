import { type JWTVerifyGetKey, createRemoteJWKSet, jwtVerify } from "jose";

export function createAccessVerifier(
	config: { issuer: string; audience: string; emails: readonly string[] },
	key?: JWTVerifyGetKey,
) {
	const keys =
		key ??
		createRemoteJWKSet(new URL("/cdn-cgi/access/certs", config.issuer), { timeoutDuration: 5000 });
	return async (assertion: string) => {
		const { payload } = await jwtVerify(assertion, keys, {
			issuer: config.issuer,
			audience: config.audience,
			algorithms: ["RS256"],
			requiredClaims: ["exp", "iat", "sub", "email"],
		});
		if (
			typeof payload.sub !== "string" ||
			!payload.sub.trim() ||
			typeof payload.email !== "string" ||
			!config.emails.includes(payload.email)
		)
			throw new Error("unauthorized");
		return { owner: JSON.stringify([config.issuer, payload.sub]) };
	};
}
