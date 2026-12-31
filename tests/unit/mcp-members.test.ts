import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";
import { expect, it, vi } from "vitest";
import { getHealth } from "../../src/application/health/get-health";
import type { ScheduleCommand } from "../../src/application/ports/schedule-command";
import { createMcp } from "../../src/bootstrap/mcp";
import { mcpMembers } from "../../src/bootstrap/mcp-members";
import { createMcpAuthenticator } from "../../src/infrastructure/auth/mcp-oauth";
import { createRouter } from "../../src/presentation/router/create-router";

const owner = `U${"1".repeat(32)}`;
const other = `U${"2".repeat(32)}`;
const members = [
	{ email: "owner@example.test", line_user_id: owner },
	{ email: "other@example.test", line_user_id: other },
	{ email: "unlinked@example.test" },
] as const;
const legacy = { MCP_ACCESS_EMAIL: "owner@example.test", MCP_LINE_USER_ID: owner };

it("retains legacy identity only when explicitly in legacy mode and validates new membership", () => {
	expect(mcpMembers(legacy)).toEqual({ members: [members[0]], legacy: true });
	expect(mcpMembers({ ...legacy, MCP_ACCESS_MEMBERS: "legacy" })).toEqual(mcpMembers(legacy));
	expect(mcpMembers({ ...legacy, MCP_ACCESS_MEMBERS: JSON.stringify(members) })).toEqual({
		members,
		legacy: false,
	});
	for (const raw of [
		"",
		"null",
		"[]",
		"{",
		JSON.stringify([members[0], members[0]]),
		JSON.stringify([{ ...members[0], line_user_id: other }, members[1]]),
	]) {
		expect(mcpMembers({ ...legacy, MCP_ACCESS_MEMBERS: raw })).toBeUndefined();
	}
});

it("authenticates signed requests and passes only the caller's actor to family schedule RPC", async () => {
	const resource = "https://test.example.test/mcp";
	const issuer = "https://fictional.cloudflareaccess.com";
	const audience = "mcp";
	const keys = await generateKeyPair("RS256", { extractable: true });
	const jwks = createLocalJWKSet({
		keys: [{ ...(await exportJWK(keys.publicKey)), kid: "test", alg: "RS256" }],
	});
	const schedule = vi.fn(async (_command: ScheduleCommand, _actor: string) => ({
		ok: true as const,
		text: "ok",
	}));
	const mcp = createMcp({
		...legacy,
		MCP_ACCESS_MEMBERS: JSON.stringify(members),
		MCP_RESOURCE: resource,
		MCP_ACCESS_TEAM: "fictional",
		MCP_ACCESS_AUD: audience,
		DB: { prepare: vi.fn() } as unknown as D1Database,
		LINE_ALLOWED_GROUP_ID: `C${"1".repeat(32)}`,
		CONVERSATIONS: { idFromName: vi.fn(), get: () => ({ schedule }) },
	});
	if (!mcp) throw Error("missing fixture");
	const router = createRouter({
		getHealth,
		mcp: { ...mcp, authenticate: createMcpAuthenticator({ issuer, audience, members }, jwks) },
	});
	const token = (email: string, aud = audience) =>
		new SignJWT({ email })
			.setProtectedHeader({ alg: "RS256", kid: "test" })
			.setIssuer(issuer)
			.setAudience(aud)
			.setSubject(email)
			.setIssuedAt()
			.setExpirationTime("5m")
			.sign(keys.privateKey);
	async function connect(email: string) {
		const client = new Client({ name: "test", version: "1" });
		await client.connect(
			new StreamableHTTPClientTransport(new URL(resource), {
				requestInit: { headers: { "Cf-Access-Jwt-Assertion": await token(email) } },
				fetch: async (url, init) => router.fetch(new Request(url, init)),
			}),
		);
		return client;
	}
	const a = await connect(members[0].email);
	const b = await connect(members[1].email);
	const c = await connect(members[2].email);
	try {
		const arguments_ = {
			title: "架空の予定",
			kind: "once",
			at: "2027-01-10T12:00:00+09:00",
			names: ["自分"],
			key: "same-operation",
		};
		for (const client of [a, b, a])
			expect(
				(await client.callTool({ name: "create_task", arguments: arguments_ })).isError,
			).not.toBe(true);
		const [first, second, replay] = schedule.mock.calls;
		if (!first || !second || !replay) throw Error("missing schedule calls");
		expect([first[1], second[1], replay[1]]).toEqual([owner, other, owner]);
		expect(first[0]).toEqual(replay[0]);
		expect(first[0]).not.toEqual(second[0]);
		expect((await c.listTools()).tools.map((tool) => tool.name)).not.toContain("complete_task");
		for (const assertion of [
			await token("unknown@example.test"),
			await token(members[0].email, "web"),
		]) {
			expect(
				(await router.request(resource, { headers: { "Cf-Access-Jwt-Assertion": assertion } }))
					.status,
			).toBe(401);
		}
	} finally {
		await a.close();
		await b.close();
		await c.close();
	}
});
