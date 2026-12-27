import { CompactEncrypt, base64url, compactDecrypt } from "jose";
import { z } from "zod";
import type { Connection, Provider, Source } from "../../application/ports/calendar-accounts";

export interface CalendarBindings {
	GOOGLE_FAMILY_CALENDAR_ID?: string;
	GOOGLE_SERVICE_ACCOUNT_JSON?: string;
	LINE_LOGIN_CHANNEL_ID?: string;
	LINE_LOGIN_CHANNEL_SECRET?: string;
	GOOGLE_CALENDAR_CLIENT_ID?: string;
	GOOGLE_CALENDAR_CLIENT_SECRET?: string;
	CALENDAR_TOKEN_KEY?: string;
}
const googleToken = "https://oauth2.googleapis.com/token";
const googleScope = "https://www.googleapis.com/auth/calendar.";
const googleApi = "https://www.googleapis.com/calendar/v3";
const lineApi = "https://api.line.me/oauth2/v2.1";
const encoder = new TextEncoder();
export function providers(env: CalendarBindings) {
	return {
		line: !!(env.LINE_LOGIN_CHANNEL_ID && env.LINE_LOGIN_CHANNEL_SECRET),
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
function credentials(env: CalendarBindings, provider: Provider) {
	const line = provider === "line";
	const client_id = line ? env.LINE_LOGIN_CHANNEL_ID : env.GOOGLE_CALENDAR_CLIENT_ID;
	const client_secret = line ? env.LINE_LOGIN_CHANNEL_SECRET : env.GOOGLE_CALENDAR_CLIENT_SECRET;
	if (!client_id || !client_secret) throw Error("Missing OAuth settings");
	return { client_id, client_secret };
}
function scopes(write: boolean) {
	return [
		"openid",
		"email",
		`${googleScope}calendarlist.readonly`,
		`${googleScope}freebusy`,
		googleScope + (write ? "events.owned" : "events.owned.readonly"),
	];
}
export function loginUrl(
	env: CalendarBindings,
	provider: Provider,
	redirect_uri: string,
	state: string,
	challenge: string,
) {
	const line = provider === "line";
	const url = new URL(
		line
			? "https://access.line.me/oauth2/v2.1/authorize"
			: "https://accounts.google.com/o/oauth2/v2/auth",
	);
	url.search = new URLSearchParams({
		client_id: credentials(env, provider).client_id,
		state,
		redirect_uri,
		response_type: "code",
		code_challenge: challenge,
		code_challenge_method: "S256",
		scope: line ? "openid" : scopes(provider === "edit").join(" "),
		...(line ? { nonce: state } : { access_type: "offline", prompt: "consent select_account" }),
	}).toString();
	return url.href;
}
async function post(url: string, params: Record<string, string>) {
	const response = await fetch(url, {
		method: "POST",
		body: new URLSearchParams(params),
		redirect: "error",
		signal: AbortSignal.timeout(8000),
	});
	if (!response.ok) throw Error("Authorization failed");
	return response.json();
}
export async function exchange(
	env: CalendarBindings,
	provider: Provider,
	code: string,
	code_verifier: string,
	redirect_uri: string,
) {
	const config = credentials(env, provider);
	return post(provider === "line" ? `${lineApi}/token` : googleToken, {
		...config,
		code,
		code_verifier,
		redirect_uri,
		grant_type: "authorization_code",
	});
}
export async function lineSpeaker(env: CalendarBindings, result: unknown, state: string) {
	const { id_token } = z.object({ id_token: z.string().min(1) }).parse(result);
	const claims = await post(`${lineApi}/verify`, {
		id_token,
		nonce: state,
		client_id: credentials(env, "line").client_id,
	});
	return z
		.object({ sub: z.string().regex(/^U[0-9a-f]{32}$/), nonce: z.literal(state) })
		.parse(claims).sub;
}
function encryptionKey(env: CalendarBindings) {
	const key = base64url.decode(env.CALENDAR_TOKEN_KEY ?? "");
	if (key.length !== 32) throw Error("Invalid token key");
	return key;
}
export async function api(url: string, token: string, options: RequestInit = {}) {
	const headers = new Headers(options.headers);
	headers.set("Authorization", `Bearer ${token}`);
	const response = await fetch(url, {
		...options,
		headers,
		redirect: "error",
		signal: AbortSignal.timeout(8000),
	});
	if (!response.ok) throw Error("Calendar request failed");
	return response.json();
}
export async function googleAccount(
	env: CalendarBindings,
	result: unknown,
	member: string,
	write: boolean,
) {
	const { access_token, refresh_token, scope } = z
		.object({
			access_token: z.string().min(1),
			refresh_token: z.string().min(1),
			scope: z.string(),
		})
		.parse(result);
	if (
		!scopes(write)
			.slice(2)
			.every((s) => scope.split(" ").includes(s))
	)
		throw Error("Missing scope");
	const user = z
		.object({ sub: z.string().min(1), email: z.email(), email_verified: z.literal(true) })
		.parse(await api("https://openidconnect.googleapis.com/v1/userinfo", access_token));
	const id = crypto.randomUUID();
	const token = await new CompactEncrypt(encoder.encode(refresh_token))
		.setProtectedHeader({ alg: "dir", enc: "A256GCM", kid: id })
		.encrypt(encryptionKey(env));
	const row: Connection = {
		id,
		member,
		subject: user.sub,
		email: user.email,
		token,
		writable: Number(write),
	};
	const data = await api(
		`${googleApi}/users/me/calendarList?minAccessRole=owner&maxResults=250&fields=nextPageToken,items(id,summary,accessRole)`,
		access_token,
	);
	const { items } = z
		.object({
			nextPageToken: z.never().optional(),
			items: z
				.array(
					z.object({ id: z.string().min(1), summary: z.string(), accessRole: z.literal("owner") }),
				)
				.min(1)
				.max(90),
		})
		.parse(data);
	// A legacy family calendar is managed independently with its own credentials.
	const sharedId = env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim()
		? env.GOOGLE_FAMILY_CALENDAR_ID?.trim()
		: undefined;
	return { row, items: items.filter((c) => c.id !== sharedId) };
}
export async function accessToken(env: CalendarBindings, source: Source) {
	const { protectedHeader, plaintext } = await compactDecrypt(source.token, encryptionKey(env), {
		keyManagementAlgorithms: ["dir"],
		contentEncryptionAlgorithms: ["A256GCM"],
	});
	if (protectedHeader.kid !== source.connection) throw Error("Wrong account");
	const token = await post(googleToken, {
		...credentials(env, "google"),
		grant_type: "refresh_token",
		refresh_token: new TextDecoder().decode(plaintext),
	});
	return z.object({ access_token: z.string().min(1) }).parse(token).access_token;
}
