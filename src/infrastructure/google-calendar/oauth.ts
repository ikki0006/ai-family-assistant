import { CompactEncrypt, base64url, compactDecrypt } from "jose";
import { z } from "zod";
import {
	CalendarLinkError,
	type CalendarLinkFailure,
	type Connection,
	type Source,
} from "../../application/ports/calendar-accounts";

export interface CalendarBindings {
	GOOGLE_FAMILY_CALENDAR_ID?: string;
	GOOGLE_SERVICE_ACCOUNT_JSON?: string;
	GOOGLE_CALENDAR_CLIENT_ID?: string;
	GOOGLE_CALENDAR_CLIENT_SECRET?: string;
	CALENDAR_TOKEN_KEY?: string;
}
const googleToken = "https://oauth2.googleapis.com/token";
const googleScope = "https://www.googleapis.com/auth/calendar.";
const googleApi = "https://www.googleapis.com/calendar/v3";
const encoder = new TextEncoder();
export function providers(env: CalendarBindings) {
	return {
		google: !!(
			env.GOOGLE_CALENDAR_CLIENT_ID &&
			env.GOOGLE_CALENDAR_CLIENT_SECRET &&
			env.CALENDAR_TOKEN_KEY
		),
	};
}
export async function proof(verifier: string) {
	return base64url.encode(
		new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(verifier))),
	);
}
function credentials(env: CalendarBindings) {
	const client_id = env.GOOGLE_CALENDAR_CLIENT_ID;
	const client_secret = env.GOOGLE_CALENDAR_CLIENT_SECRET;
	if (!client_id || !client_secret) throw Error("Missing OAuth settings");
	return { client_id, client_secret };
}
function scopes() {
	return [
		"openid",
		"email",
		`${googleScope}calendarlist.readonly`,
		`${googleScope}freebusy`,
		`${googleScope}events.owned`,
	];
}
export function loginUrl(
	env: CalendarBindings,
	redirect_uri: string,
	state: string,
	challenge: string,
) {
	const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
	url.search = new URLSearchParams({
		client_id: credentials(env).client_id,
		state,
		redirect_uri,
		response_type: "code",
		code_challenge: challenge,
		code_challenge_method: "S256",
		scope: scopes().join(" "),
		access_type: "offline",
		prompt: "consent select_account",
	}).toString();
	return url.href;
}
async function linkStep<T>(reason: CalendarLinkFailure, run: () => Promise<T>): Promise<T> {
	try {
		return await run();
	} catch (error) {
		if (error instanceof CalendarLinkError) throw error;
		throw new CalendarLinkError(reason);
	}
}

async function post(url: string, params: Record<string, string>) {
	const response = await fetch(url, {
		method: "POST",
		body: new URLSearchParams(params),
		redirect: "manual",
		signal: AbortSignal.timeout(8000),
	});
	if (!response.ok) {
		const result = z
			.object({ error: z.string() })
			.safeParse(await response.json().catch(() => null));
		switch (result.data?.error) {
			case "invalid_client":
			case "unauthorized_client":
				throw new CalendarLinkError("client");
			case "invalid_grant":
				throw new CalendarLinkError("grant");
			default:
				throw new CalendarLinkError("token");
		}
	}
	return response.json();
}
export async function exchange(
	env: CalendarBindings,
	code: string,
	code_verifier: string,
	redirect_uri: string,
) {
	return linkStep("token", () =>
		post(googleToken, {
			...credentials(env),
			code,
			code_verifier,
			redirect_uri,
			grant_type: "authorization_code",
		}),
	);
}
function encryptionKey(env: CalendarBindings) {
	const key = base64url.decode(env.CALENDAR_TOKEN_KEY ?? "");
	if (key.length !== 32) throw Error("Invalid token key");
	return key;
}
async function checkGooglePermissions(response: Response) {
	const reasons = z.array(z.object({ reason: z.string().optional() }));
	const parsed = z
		.object({
			error: z.object({
				details: reasons.optional(),
				errors: reasons.optional(),
			}),
		})
		.safeParse(await response.json().catch(() => null));
	const error = parsed.data?.error;
	for (const { reason } of [...(error?.details ?? []), ...(error?.errors ?? [])]) {
		if (reason === "SERVICE_DISABLED" || reason === "accessNotConfigured")
			throw new CalendarLinkError("api-disabled");
		if (reason === "ACCESS_TOKEN_SCOPE_INSUFFICIENT" || reason === "insufficientPermissions")
			throw new CalendarLinkError("scope");
	}
}

export async function api(url: string, token: string, options: RequestInit = {}) {
	const headers = new Headers(options.headers);
	headers.set("Authorization", `Bearer ${token}`);
	const response = await fetch(url, {
		...options,
		headers,
		redirect: "manual",
		signal: AbortSignal.timeout(8000),
	});
	if (response.status === 403) await checkGooglePermissions(response);
	if (!response.ok) throw Error("Calendar request failed");
	return response.status === 204 ? null : response.json();
}
export async function googleAccount(env: CalendarBindings, result: unknown, member: string) {
	const parsed = z
		.object({
			access_token: z.string().min(1),
			refresh_token: z.string().optional(),
			scope: z.string(),
		})
		.safeParse(result);
	if (!parsed.success) throw new CalendarLinkError("token");
	const { access_token, refresh_token, scope } = parsed.data;
	if (
		!scopes()
			.slice(2)
			.every((s) => scope.split(" ").includes(s))
	)
		throw new CalendarLinkError("scope");
	if (!refresh_token) throw new CalendarLinkError("refresh");
	const user = await linkStep("identity", async () =>
		z
			.object({ sub: z.string().min(1), email: z.email(), email_verified: z.literal(true) })
			.parse(await api("https://openidconnect.googleapis.com/v1/userinfo", access_token)),
	);
	const id = crypto.randomUUID();
	const token = await linkStep("key", () =>
		new CompactEncrypt(encoder.encode(refresh_token))
			.setProtectedHeader({ alg: "dir", enc: "A256GCM", kid: id })
			.encrypt(encryptionKey(env)),
	);
	const row: Connection = {
		id,
		member,
		subject: user.sub,
		email: user.email,
		token,
		writable: 1,
	};
	const { items } = await linkStep("calendar-list", async () => {
		const data = await api(
			`${googleApi}/users/me/calendarList?minAccessRole=owner&maxResults=250&fields=nextPageToken,items(id,summary,accessRole)`,
			access_token,
		);
		return z
			.object({
				nextPageToken: z.never().optional(),
				items: z
					.array(
						z.object({
							id: z.string().min(1),
							summary: z.string(),
							accessRole: z.literal("owner"),
						}),
					)
					.min(1)
					.max(90),
			})
			.parse(data);
	});
	// A legacy family calendar is managed independently with its own credentials.
	const sharedId = env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim()
		? env.GOOGLE_FAMILY_CALENDAR_ID?.trim()
		: undefined;
	return { row, items: items.filter((c) => c.id !== sharedId) };
}
type StoredToken = Pick<Source, "connection" | "token">;
export async function checkConnection(env: CalendarBindings, source: StoredToken) {
	const token = await accessToken(env, source);
	const result = await api(`${googleApi}/users/me/calendarList?maxResults=1&fields=kind`, token);
	z.object({ kind: z.literal("calendar#calendarList") }).parse(result);
}
export async function accessToken(env: CalendarBindings, source: StoredToken) {
	const { protectedHeader, plaintext } = await compactDecrypt(source.token, encryptionKey(env), {
		keyManagementAlgorithms: ["dir"],
		contentEncryptionAlgorithms: ["A256GCM"],
	});
	if (protectedHeader.kid !== source.connection) throw Error("Wrong account");
	const token = await post(googleToken, {
		...credentials(env),
		grant_type: "refresh_token",
		refresh_token: new TextDecoder().decode(plaintext),
	});
	return z.object({ access_token: z.string().min(1) }).parse(token).access_token;
}
