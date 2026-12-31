import { type JWTVerifyGetKey, createRemoteJWKSet, jwtVerify } from "jose";

// Only public keys are cached per issuer within an isolate. jose handles expiry and key rotation.
const issuers = new Map<string, JWTVerifyGetKey>();
function publicKeys(issuer: string) {
	const cached = issuers.get(issuer);
	if (cached) return cached;
	const keys = createRemoteJWKSet(new URL("/cdn-cgi/access/certs", issuer), {
		timeoutDuration: 5000,
	});
	issuers.set(issuer, keys);
	return keys;
}

export function createAccessVerifier(
	config: { issuer: string; audience: string; emails: readonly string[] },
	key?: JWTVerifyGetKey,
) {
	const keys = key ?? publicKeys(config.issuer);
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
		return { owner: JSON.stringify([config.issuer, payload.sub]), email: payload.email };
	};
}
