import { env } from "cloudflare:workers";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import claimsMigration from "../../migrations/0001_generation_claims.sql?raw";
import migration from "../../migrations/0010_private_balances.sql?raw";
import assetsMigration from "../../migrations/0016_assets.sql?raw";
import moneytreeMigration from "../../migrations/0019_moneytree.sql?raw";
import moneytreeIdMigration from "../../migrations/0020_moneytree_account_id.sql?raw";
import balanceVersion from "../../migrations/0021_balance_account_version.sql?raw";
import weeklySettings from "../../migrations/0022_weekly_asset_suggestions.sql?raw";
import fundsMigration from "../../migrations/0023_family_asset_funds.sql?raw";
import spendingMigration from "../../migrations/0024_family_asset_spending.sql?raw";
import householdMigration from "../../migrations/0025_family_asset_household.sql?raw";
import reviewMigration from "../../migrations/0026_family_asset_review.sql?raw";
import principalMigration from "../../migrations/0027_household_principal.sql?raw";
import proposalMigration from "../../migrations/0028_moneytree_household.sql?raw";
import spendingCards from "../../migrations/0032_spending_cards.sql?raw";
import { reportSource } from "../../src/application/balances/asset-report";
import { familyAssets } from "../../src/application/balances/assets";
import { consult } from "../../src/application/balances/consult";
import { lineFinance } from "../../src/application/balances/line-finance";
import { financeText } from "../../src/application/balances/line-input";
import { manageBalances } from "../../src/application/balances/manage-balances";
import { getHealth } from "../../src/application/health/get-health";
import type { Bindings } from "../../src/bootstrap/create-app";
import { createApp } from "../../src/bootstrap/create-app";
import { processGenerationBatch } from "../../src/bootstrap/process-generation-batch";
import { createWeb } from "../../src/bootstrap/web";
import { createMcpAuthenticator } from "../../src/infrastructure/auth/mcp-oauth";
import { assetStore } from "../../src/infrastructure/persistence/d1/assets";
import { createBalanceRepository } from "../../src/infrastructure/persistence/d1/balances";
import { registerBalanceTools } from "../../src/presentation/mcp/assets";
import { createRouter } from "../../src/presentation/router/create-router";

const db = (env as unknown as { DB: D1Database }).DB;
const resource = "https://balances.example.test/mcp";
const issuer = "https://fictional.cloudflareaccess.com";
const config = {
	resource,
	issuer,
	subject: "fictional-owner",
	audience: "fake-application-aud",
	email: "owner@example.test",
};
let keys: Awaited<ReturnType<typeof generateKeyPair>>;
let jwks: ReturnType<typeof createLocalJWKSet>;
const group = `C${"a".repeat(32)}`;
const repo = createBalanceRepository(db, group, () => Date.parse("2026-11-03T12:00:00Z"));
const owner = JSON.stringify([issuer, config.subject]);
const service = manageBalances(repo, owner);
const input = {
	balance_yen: 123456,
	as_of: "2026-11-03T09:00:00+09:00",
	idempotency_key: "fake-key-001",
};
import assetSettings from "../../migrations/0017_family_asset_settings.sql?raw";
beforeAll(async () => {
	await db.exec(assetSettings.replaceAll("\n", " "));
	await db.exec(weeklySettings);
	await db.exec(spendingMigration.replaceAll("\n", " "));
	await db.exec(spendingCards.replaceAll("\n", " "));
	await db.exec(reviewMigration.replaceAll("\n", " "));
	await db.exec(householdMigration.replaceAll("\n", " "));
	await db.exec(principalMigration);
	await db.exec(proposalMigration);
	await db.exec(fundsMigration.replaceAll("\n", " "));
	await db.exec(migration.replace(/--[^\n]*/g, "").replace(/\n/g, " "));
	await db.exec(assetsMigration.replace(/--[^\n]*/g, "").replace(/\n/g, " "));
	await db.exec(moneytreeMigration.replaceAll("\n", " "));
	await db.exec(moneytreeIdMigration.replaceAll("\n", " "));
	await db.exec(balanceVersion);
	await db.exec(claimsMigration.replace(/--[^\n]*/g, "").replace(/\n/g, " "));
	keys = await generateKeyPair("RS256", { extractable: true });
	jwks = createLocalJWKSet({
		keys: [{ ...(await exportJWK(keys.publicKey)), kid: "fake-key", alg: "RS256" }],
	});
});
beforeEach(async () => {
	await db.prepare("DELETE FROM family_asset_spending_cards").run();
	await db.prepare("DELETE FROM family_asset_household").run();
	await db.prepare("DELETE FROM private_balance_records").run();
	await db.prepare("DELETE FROM private_balance_accounts").run();
});
async function token(
	options: {
		subject?: string;
		email?: string | null;
		audience?: string;
		issuer?: string;
		expired?: boolean;
		wrongKey?: boolean;
	} = {},
) {
	const key = options.wrongKey ? (await generateKeyPair("RS256")).privateKey : keys.privateKey;
	return new SignJWT({ email: options.email === undefined ? config.email : options.email })
		.setProtectedHeader({ alg: "RS256", kid: "fake-key" })
		.setIssuer(options.issuer ?? issuer)
		.setAudience([options.audience ?? config.audience])
		.setSubject(options.subject ?? config.subject)
		.setIssuedAt()
		.setExpirationTime(options.expired ? 1 : "5m")
		.sign(key);
}
function app() {
	return createRouter({
		getHealth,
		mcp: {
			resource,
			server: ({ owner }) =>
				registerBalanceTools(new McpServer({ name: "test", version: "1" }), repo, owner, group),
			authenticate: createMcpAuthenticator({ ...config, members: [{ email: config.email }] }, jwks),
		},
	});
}
async function connect() {
	const router = app();
	const client = new Client({ name: "local-balance-test", version: "1.0" });
	const transport = new StreamableHTTPClientTransport(new URL(resource), {
		requestInit: { headers: { "Cf-Access-Jwt-Assertion": await token() } },
		fetch: async (url, init) => router.fetch(new Request(url, init)),
	});
	await client.connect(transport);
	return client;
}
function data(result: Awaited<ReturnType<Client["callTool"]>>) {
	expect(result.isError).not.toBe(true);
	return (result.structuredContent as { data: Record<string, unknown> }).data;
}
it("initializes the official client, lists five tools and completes registration, recording, history and summary", async () => {
	const client = await connect();
	try {
		expect((await client.listTools()).tools.map((t) => t.name)).toEqual([
			"create_account",
			"list_accounts",
			"record_balance",
			"list_balance_history",
			"get_balance_summary",
			"set_moneytree_link",
			"sync_moneytree_balances",
			"propose_moneytree_household",
		]);
		const account = data(
			await client.callTool({
				name: "create_account",
				arguments: { display_name: "架空の生活口座" },
			}),
		);
		const saved = data(
			await client.callTool({
				name: "record_balance",
				arguments: { ...input, account_id: account.id },
			}),
		);
		expect(saved.as_of).toBe("2026-11-03T00:00:00.000Z");
		expect(saved.recorded_at).toBe("2026-11-03T12:00:00.000Z");
		expect(data(await client.callTool({ name: "list_accounts", arguments: {} }))).toEqual([
			account,
		]);
		expect(
			data(
				await client.callTool({
					name: "list_balance_history",
					arguments: {
						account_id: account.id,
						from: "2026-11-01T00:00:00Z",
						to: "2026-11-04T00:00:00Z",
						limit: 10,
					},
				}),
			),
		).toEqual([saved]);
		expect(
			data(await client.callTool({ name: "get_balance_summary", arguments: {} })),
		).toMatchObject({ total_yen: "123456", bank_verified: false, source: "user_reported" });
	} finally {
		await client.close();
	}
});
it("rejects missing, malformed, wrong-signature, expired, wrong-audience, wrong-issuer and other-user tokens", async () => {
	const router = app();
	const invalid = ["", "broken"];
	for (const options of [
		{ expired: true },
		{ wrongKey: true },
		{ subject: "" },
		{ email: "other@example.test" },
		{ email: null },
		{ audience: resource },
		{ issuer: "https://other.example/" },
	])
		invalid.push(await token(options));
	for (const assertion of invalid) {
		const response = await router.request(resource, {
			method: "POST",
			headers: { "Cf-Access-Jwt-Assertion": assertion },
		});
		expect(response.status).toBe(401);
	}
});
it("never trusts Bearer, a claimed email or a different public host and leaves discovery to Access", async () => {
	const router = app();
	expect(
		(
			await router.request(resource, {
				headers: {
					authorization: `Bearer ${await token()}`,
					"Cf-Access-Authenticated-User-Email": config.email,
				},
			})
		).status,
	).toBe(401);
	expect(
		(
			await router.request("https://other.example.test/mcp", {
				headers: { "Cf-Access-Jwt-Assertion": await token() },
			})
		).status,
	).toBe(403);
	expect((await router.request("/.well-known/oauth-protected-resource/mcp")).status).toBe(404);
});
it("rejects hostile origins and URL credentials, and stays closed without configuration", async () => {
	const router = app();
	expect(
		(await router.request(resource, { headers: { origin: "https://evil.example" } })).status,
	).toBe(403);
	expect((await router.request(`${resource}?access_token=fake`)).status).toBe(400);
	expect((await createApp().request(resource)).status).toBe(503);
});
it("disables write tools in read-only mode and rejects owner_id as an argument", async () => {
	const client = await connect();
	try {
		const tools = (await client.listTools()).tools;
		expect(tools.filter((t) => t.annotations?.readOnlyHint === false).map((t) => t.name)).toEqual([
			"create_account",
			"record_balance",
			"set_moneytree_link",
			"sync_moneytree_balances",
			"propose_moneytree_household",
		]);
		expect(
			(
				await client.callTool({
					name: "create_account",
					arguments: { display_name: "架空", owner_id: "other" },
				})
			).isError,
		).toBe(true);
		expect(
			(await client.callTool({ name: "list_accounts", arguments: { owner_id: "other" } })).isError,
		).toBe(true);
		expect(await service.listAccounts()).toEqual([]);
	} finally {
		await client.close();
	}
});
it("protects every repository operation across family groups", async () => {
	const account = await service.createAccount("本人");
	await service.recordBalance({ ...input, account_id: account.id });
	const other = manageBalances(
		createBalanceRepository(db, "another", () => Date.parse("2026-11-03T12:00:00Z")),
		"other-owner",
	);
	expect(await other.listAccounts()).toEqual([]);
	expect((await other.summary()).accounts).toEqual([]);
	await expect(other.recordBalance({ ...input, account_id: account.id })).rejects.toThrow(
		"account_not_found",
	);
	await expect(
		other.history(account.id, "2026-01-01T00:00:00Z", "2026-12-31T00:00:00Z", 10),
	).rejects.toThrow("account_not_found");
	const otherAccount = await other.createAccount("別人");
	await other.recordBalance({ ...input, account_id: otherAccount.id });
	expect((await service.summary()).total_yen).toBe("123456");
});
it("deduplicates concurrent retransmissions atomically and rejects different content", async () => {
	const account = await service.createAccount("架空");
	const request = { ...input, account_id: account.id };
	const results = await Promise.all(
		Array.from({ length: 8 }, () => service.recordBalance(request)),
	);
	expect(results.every((r) => r.sequence === results[0]?.sequence)).toBe(true);
	expect(
		await service.history(account.id, "2026-01-01T00:00:00Z", "2026-12-31T00:00:00Z", 100),
	).toHaveLength(1);
	await expect(service.recordBalance({ ...request, balance_yen: 999 })).rejects.toThrow(
		"idempotency_conflict",
	);
	await expect(
		service.recordBalance({ ...request, as_of: "2026-11-02T00:00:00Z" }),
	).rejects.toThrow("idempotency_conflict");
	const second = await service.createAccount("別口座");
	await expect(service.recordBalance({ ...request, account_id: second.id })).rejects.toThrow(
		"idempotency_conflict",
	);
	expect(await service.recordBalance({ ...request, as_of: "2026-11-03T00:00:00Z" })).toEqual(
		results[0],
	);
});
it("allows exactly one of two different concurrent payloads with the same key", async () => {
	const account = await service.createAccount("架空");
	const results = await Promise.allSettled(
		[1, 2].map((balance_yen) =>
			service.recordBalance({ ...input, account_id: account.id, balance_yen }),
		),
	);
	expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
	expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
});
it("uses as_of first, append sequence for corrections, and sums only one record per account", async () => {
	const a = await service.createAccount("A");
	const b = await service.createAccount("B");
	await service.createAccount("未記録");
	const first = await service.recordBalance({ ...input, account_id: a.id, balance_yen: 100 });
	await service.recordBalance({
		...input,
		account_id: a.id,
		balance_yen: 500,
		as_of: "2026-10-01T00:00:00Z",
		idempotency_key: "old-key-001",
	});
	expect((await service.summary()).total_yen).toBe("100");
	const correction = await service.recordBalance({
		...input,
		account_id: a.id,
		balance_yen: 150,
		idempotency_key: "correction-001",
	});
	expect(correction.recorded_at).toBe(first.recorded_at);
	expect(correction.sequence).toBeGreaterThan(first.sequence);
	await service.recordBalance({
		...input,
		account_id: b.id,
		balance_yen: 50,
		as_of: "2026-11-01T00:00:00Z",
		idempotency_key: "second-key-001",
	});
	const summary = await service.summary();
	expect(summary.total_yen).toBe("200");
	expect(summary.accounts.find((e) => e.account.id === a.id)?.record).toEqual(correction);
	expect(summary.accounts.filter((e) => !e.record)).toHaveLength(1);
	const history = await service.history(a.id, input.as_of, input.as_of, 1);
	expect(history).toEqual([correction]);
});
it("preserves integer precision of sums beyond safe JS integer range", async () => {
	for (const key of ["max-key-001", "max-key-002"]) {
		const account = await service.createAccount("最大値の架空口座");
		await service.recordBalance({
			...input,
			account_id: account.id,
			balance_yen: Number.MAX_SAFE_INTEGER,
			idempotency_key: key,
		});
	}
	expect((await service.summary()).total_yen).toBe("18014398509481982");
});
it("validates integer amounts, timezone, calendar dates, ranges and limits", async () => {
	const account = await service.createAccount("架空");
	for (const balance_yen of [
		1.1,
		Number.MAX_SAFE_INTEGER + 1,
		Number.NaN,
		Number.POSITIVE_INFINITY,
	])
		expect(() => service.recordBalance({ ...input, account_id: account.id, balance_yen })).toThrow(
			"invalid_amount",
		);
	for (const as_of of [
		"2026-11-03",
		"2026-11-03T12:00:00",
		"2026-02-30T00:00:00Z",
		"2026-11-03T24:00:00Z",
	])
		expect(() => service.recordBalance({ ...input, account_id: account.id, as_of })).toThrow(
			"invalid_datetime",
		);
	expect(() => service.history(account.id, "2026-11-04T00:00:00Z", input.as_of, 10)).toThrow();
	expect(() => service.history(account.id, input.as_of, input.as_of, 101)).toThrow();
});
it("does not send financial operations to LINE, AI or diagnostics", async () => {
	const reply = vi.fn();
	const failure = vi.fn();
	const logs = vi.spyOn(console, "log");
	const errors = vi.spyOn(console, "error");
	const router = createRouter({
		getHealth,
		diagnostics: { failure, groupSetup: vi.fn() },
		line: { verifySignature: async () => true, respond: reply },
		mcp: {
			resource,
			server: ({ owner }) =>
				registerBalanceTools(new McpServer({ name: "test", version: "1" }), repo, owner, group),
			authenticate: createMcpAuthenticator({ ...config, members: [{ email: config.email }] }, jwks),
		},
	});
	const response = await router.request(resource, {
		method: "POST",
		headers: {
			"Cf-Access-Jwt-Assertion": await token(),
			"Content-Type": "application/json",
			Accept: "application/json, text/event-stream",
		},
		body: JSON.stringify({
			jsonrpc: "2.0",
			id: 1,
			method: "tools/call",
			params: { name: "create_account", arguments: { display_name: "架空の非公開口座" } },
		}),
	});
	expect(response.status).toBe(200);
	expect(reply).not.toHaveBeenCalled();
	expect(failure).not.toHaveBeenCalled();
	expect(logs).not.toHaveBeenCalled();
	expect(errors).not.toHaveBeenCalled();
	logs.mockRestore();
	errors.mockRestore();
});

it("keeps recorded balances out of the existing LINE generation input", async () => {
	const account = await service.createAccount("PRIVATE_FINANCE_MARKER");
	await service.recordBalance({ ...input, account_id: account.id, balance_yen: 987654321 });
	const run = vi.fn(async () =>
		Response.json({ candidates: [{ content: { parts: [{ text: "記録は参照できません。" }] } }] }),
	);
	const send = vi.fn<typeof fetch>(async () => Response.json({}));
	const group = `C${"1".repeat(32)}`;
	const queued: unknown[] = [];
	const bindings: Bindings = {
		JOBS_QUEUE: {
			send: async (job: unknown) => {
				queued.push(job);
			},
		} as unknown as Queue,
		DB: db,
		LINE_CHANNEL_SECRET: "fictional-secret",
		LINE_CHANNEL_ACCESS_TOKEN: "fictional-token",
		LINE_ALLOWED_GROUP_ID: group,
		AI_GATEWAY_ID: "fake-gateway",
		AI: { gateway: () => ({ run }) } as unknown as Ai,
	};
	const router = createApp(bindings, send);
	const body = JSON.stringify({
		events: [
			{
				type: "message",
				webhookEventId: "fake-finance-isolation",
				replyToken: "fake-reply",
				source: { type: "group", groupId: group, userId: "fake-user" },
				message: {
					type: "text",
					text: "@bot 残高を教えて",
					mention: { mentionees: [{ type: "user", isSelf: true, index: 0, length: 4 }] },
				},
			},
		],
	});
	const key = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode("fictional-secret"),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const signature = btoa(
		String.fromCharCode(
			...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body))),
		),
	);
	expect(
		(
			await router.request("https://balances.example.test/webhooks/line", {
				method: "POST",
				headers: { "x-line-signature": signature },
				body,
			})
		).status,
	).toBe(200);
	expect(queued).toHaveLength(1);
	const ack = vi.fn();
	const retry = vi.fn();
	await processGenerationBatch(
		{
			queue: "fake",
			messages: [{ body: queued[0], ack, retry }],
		} as unknown as MessageBatch<unknown>,
		bindings,
		send,
	);
	expect(retry).not.toHaveBeenCalled();
	expect(ack).toHaveBeenCalledOnce();
	expect(run).toHaveBeenCalledOnce();
	expect(JSON.stringify(run.mock.calls)).not.toContain("PRIVATE_FINANCE_MARKER");
	expect(JSON.stringify(run.mock.calls)).not.toContain("987654321");
	expect(send).toHaveBeenCalledOnce();
});

it("wires family /mcp without LINE credentials and obtains only the configured public JWKS", async () => {
	const publicKeys = {
		keys: [{ ...(await exportJWK(keys.publicKey)), kid: "fake-key", alg: "RS256" }],
	};
	const info = vi.spyOn(console, "info").mockImplementation(() => {});
	const network = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
		expect(String(url)).toBe(`${issuer}/cdn-cgi/access/certs`);
		return Response.json(publicKeys);
	});
	try {
		const router = () =>
			createApp({
				DB: db,
				LINE_ALLOWED_GROUP_ID: group,
				CONVERSATIONS: { idFromName: vi.fn(), get: vi.fn() },
				MCP_RESOURCE: resource,
				MCP_ACCESS_TEAM: "fictional",
				MCP_ACCESS_AUD: config.audience,
				MCP_ACCESS_EMAIL: config.email,
			});
		const response = await router().request(resource, {
			method: "POST",
			headers: {
				"Cf-Access-Jwt-Assertion": await token(),
				"Content-Type": "application/json",
				Accept: "application/json, text/event-stream",
			},
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
		});
		expect(response.status).toBe(200);
		expect(
			((await response.json()) as { result: { tools: { name: string }[] } }).result.tools.map(
				(t) => t.name,
			),
		).toEqual(expect.arrayContaining(["list_accounts", "list_tasks", "get_balance_summary"]));
		const discovery = await router().request(resource, {
			method: "POST",
			headers: {
				"Cf-Access-Jwt-Assertion": await token(),
				"Content-Type": "application/json",
				"MCP-Protocol-Version": "2025-11-25",
				Accept: "application/json, text/event-stream",
			},
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
		});
		expect(discovery.status).toBe(200);
		expect(await discovery.json()).toMatchObject({
			jsonrpc: "2.0",
			id: 1,
			result: {
				tools: expect.arrayContaining(
					["plan_job", "create_agent_job", "sync_moneytree_balances"].map((name) =>
						expect.objectContaining({ name }),
					),
				),
			},
		});
		expect(network).toHaveBeenCalledOnce();
		expect(info).toHaveBeenCalledTimes(2);
		expect(JSON.parse(info.mock.calls[1]?.[0])).toEqual({
			event: "mcp_request",
			method: "tools/list",
			httpStatus: 200,
			outcome: "success",
			schemaVersion: "2.1.0",
			toolCount: 26,
			elapsedMs: expect.any(Number),
		});
		const wrong = await router().request(resource, {
			method: "POST",
			headers: { "Cf-Access-Jwt-Assertion": await token({ audience: "web" }) },
		});
		expect(wrong.status).toBe(401);
		expect(JSON.parse(info.mock.calls[2]?.[0])).toMatchObject({
			outcome: "auth_error",
			httpStatus: 401,
		});
		for (const [method, outcome] of [
			["tools/call", "tool_error"],
			["PRIVATE_METHOD", "rpc_error"],
		] as const) {
			const response = await router().request(resource, {
				method: "POST",
				headers: {
					"Cf-Access-Jwt-Assertion": await token(),
					"Content-Type": "application/json",
					Accept: "application/json, text/event-stream",
				},
				body: JSON.stringify({
					jsonrpc: "2.0",
					id: "PRIVATE_REQUEST_ID",
					method,
					params: {
						name: "record_balance",
						arguments: { ...input, account_id: crypto.randomUUID() },
					},
				}),
			});
			expect(response.status).toBe(200);
			expect(JSON.parse(info.mock.calls.at(-1)?.[0])).toEqual({
				event: "mcp_request",
				method: method === "tools/call" ? method : "other",
				httpStatus: 200,
				outcome,
				schemaVersion: "2.1.0",
				elapsedMs: expect.any(Number),
			});
		}
		expect(network).toHaveBeenCalledOnce();
	} finally {
		network.mockRestore();
		info.mockRestore();
	}
});

it("rejects extra bank credentials and oversized request bodies", async () => {
	const client = await connect();
	try {
		const response = await client.callTool({
			name: "create_account",
			arguments: {
				display_name: "架空",
				bank_password: "not-a-real-secret",
				account_number: "0000000",
			},
		});
		expect(response.isError).toBe(true);
		expect(await service.listAccounts()).toEqual([]);
	} finally {
		await client.close();
	}
	const response = await app().request(resource, {
		method: "POST",
		headers: { "Cf-Access-Jwt-Assertion": await token(), "Content-Type": "application/json" },
		body: "x".repeat(17 * 1024),
	});
	expect(response.status).toBe(413);
});

it("shares MCP records with verified family Web subjects using a separate audience", async () => {
	const account = await service.createAccount("テスト口座");
	await service.recordBalance({ ...input, as_of: "2020-01-01T00:00:00Z", account_id: account.id });
	const web = createWeb({
		DB: db,
		WEB_ACCESS_TEAM: "fictional",
		WEB_ACCESS_EMAILS: config.email,
		WEB_ACCESS_AUD: "web",
		LINE_ALLOWED_GROUP_ID: `C${"a".repeat(32)}`,
		ASSETS: { fetch: vi.fn() },
	});
	if (!web) throw Error("missing web");
	const verify = createMcpAuthenticator(
		{ ...config, audience: "web", members: [{ email: config.email }] },
		jwks,
	);
	const router = createRouter({ getHealth, web: { ...web, verify } });
	const path = "/app/api/assets";
	const read = async (audience: string, subject = config.subject) =>
		router.request(path, {
			headers: { "Cf-Access-Jwt-Assertion": await token({ audience, subject }) },
		});
	expect((await read(config.audience)).status).toBe(403);
	expect(await (await read("web", "second")).json()).toMatchObject({
		accounts: [{ id: account.id }],
	});
	const response = await read("web");
	expect(response.headers.get("cache-control")).toContain("no-store");
	expect(await response.json()).toMatchObject({
		accounts: [{ id: account.id, history: [{ yen: input.balance_yen }] }],
	});
});

import { createMcp } from "../../src/bootstrap/mcp";
it("combines read-only family assets and schedules, refusing the retired route and Web tokens", async () => {
	const group = `C${"a".repeat(32)}`;
	const env = {
		DB: db,
		MCP_RESOURCE: resource,
		MCP_ACCESS_TEAM: "fictional",
		MCP_ACCESS_AUD: config.audience,
		MCP_ACCESS_EMAIL: config.email,
		LINE_ALLOWED_GROUP_ID: group,
		CONVERSATIONS: { idFromName: vi.fn(), get: () => ({ schedule: vi.fn() }) },
	};
	expect(createMcp({ ...env, WEB_ACCESS_AUD: config.audience })).toBeUndefined();
	expect(createMcp({ ...env, LINE_ALLOWED_GROUP_ID: "" })).toBeUndefined();
	expect(createMcp(env)).toBeDefined();
	expect(createMcp({ ...env, MCP_ACCESS_AUD: "" })).toBeUndefined();
	expect(createMcp({ ...env, MCP_ACCESS_EMAIL: "" })).toBeUndefined();
	expect(createMcp({ ...env, MCP_ACCESS_MEMBERS: "legacy" })).toBeDefined();
	for (const invalid of [
		"",
		"null",
		"not-json",
		"[]",
		JSON.stringify([{ email: config.email }, { email: config.email }]),
	])
		expect(createMcp({ ...env, MCP_ACCESS_MEMBERS: invalid })).toBeUndefined();
	expect(
		createMcp({
			...env,
			MCP_ACCESS_EMAIL: "",
			MCP_ACCESS_MEMBERS: JSON.stringify([{ email: config.email }]),
		}),
	).toBeDefined();
	expect(createMcp({ ...env, MCP_RESOURCE: "" })).toBeUndefined();
	expect(createMcp({ ...env, MCP_ACCESS_TEAM: "" })).toBeUndefined();
	const service = createMcp(env);
	if (!service) throw Error();
	const router = createRouter({
		getHealth,
		mcp: {
			...service,
			authenticate: createMcpAuthenticator({ ...config, members: [{ email: config.email }] }, jwks),
		},
	});
	const headers = { "Cf-Access-Jwt-Assertion": await token({ audience: "web" }) };
	expect((await router.request(resource, { headers })).status).toBe(401);
	expect((await router.request(resource.replace("/mcp", "/asset-mcp"), { headers })).status).toBe(
		404,
	);
	const client = new Client({ name: "test", version: "1" });
	await client.connect(
		new StreamableHTTPClientTransport(new URL(resource), {
			requestInit: { headers: { "Cf-Access-Jwt-Assertion": await token() } },
			fetch: async (url, init) => router.fetch(new Request(url, init)),
		}),
	);
	try {
		const registered = (await client.listTools()).tools;
		const tools = registered.map((t) => t.name);
		expect(tools).toEqual(
			expect.arrayContaining([
				"list_accounts",
				"list_balance_history",
				"get_balance_summary",
				"list_tasks",
				"list_reminders",
			]),
		);
		const reads = registered.filter((t) => t.annotations?.readOnlyHint).map((t) => t.name);
		expect(reads).not.toContain("record_balance");
		expect(reads).not.toContain("create_account");
		expect(tools).toEqual(
			expect.arrayContaining([
				"record_balance",
				"create_account",
				"create_reminder",
				"create_task",
				"plan_job",
			]),
		);
		expect(tools).not.toContain("complete_task");
	} finally {
		await client.close();
	}
});

const moneytree = { institution_entity_key: "test_bank", moneytree_account_id: 101 };
const profile = {
	category: "預貯金",
	bank: "架空銀行",
	holder: "テスト",
	liquid: "すぐ使える",
	plan: "通常",
	included: true,
} as const;

it("links new and existing accounts through MCP and persists daily observations across sessions", async () => {
	const client = await connect();
	const existing = await service.createAccount("予備");
	const second = { ...moneytree, moneytree_account_id: 102 };
	try {
		const add = { name: "create_account", arguments: { display_name: "生活", profile, moneytree } };
		const account = data(await client.callTool(add));
		expect(account).toMatchObject({ profile, moneytree, version: 0 });
		expect((await client.callTool(add)).isError).toBe(true);
		const link = (value: typeof second | null, version = 0) =>
			client.callTool({
				name: "set_moneytree_link",
				arguments: { account_id: existing.id, version, moneytree: value },
			});
		expect((await link(moneytree)).isError).toBe(true);
		expect(data(await link(second))).toMatchObject({ version: 1, moneytree: second });
		expect((await link(null)).isError).toBe(true);
		const entries = [
			{
				account_id: account.id,
				moneytree,
				account_currency: "JPY",
				balance_yen: 530,
				source_updated_at: "2026-11-02T18:00:00+09:00",
			},
			{ account_id: existing.id, moneytree: second, account_currency: "JPY", balance_yen: 0 },
		];
		const sync = (observed_at: string) =>
			client.callTool({ name: "sync_moneytree_balances", arguments: { observed_at, entries } });
		const at = "2026-11-02T14:58:00Z";
		const foreign = await client.callTool({
			name: "sync_moneytree_balances",
			arguments: { observed_at: at, entries: [{ ...entries[0], account_currency: "USD" }] },
		});
		expect(foreign.isError).toBe(true);
		const results = data(await sync(at));
		expect(results).toMatchObject([
			{
				status: "saved",
				record: {
					source: "moneytree",
					as_of: "2026-11-02T09:00:00.000Z",
					source_updated_at: "2026-11-02T09:00:00.000Z",
					observed_at: "2026-11-02T14:58:00.000Z",
				},
			},
			{
				status: "saved",
				record: { balance_yen: 0, as_of: "2026-11-02T14:58:00.000Z", source_updated_at: null },
			},
		]);
		expect(data(await sync("2026-11-02T14:59:00Z"))).toMatchObject([
			{ status: "already_saved" },
			{ status: "already_saved" },
		]);
		const partial = await sync("2026-11-02T15:00:00Z");
		expect(partial.structuredContent).toMatchObject({
			ok: false,
			status: "partial",
			counts: { saved: 1, already_saved: 0, rejected: 1 },
		});
		expect(data(partial)).toMatchObject([{ status: "stale" }, { status: "saved" }]);
		expect(data(await link(null, 1))).toMatchObject({ moneytree: null, version: 2 });
		const rejected = await sync("2026-11-03T07:00:00+09:00");
		expect(rejected.isError).toBe(true);
		expect(rejected.structuredContent).toMatchObject({
			ok: false,
			status: "error",
			code: "sync_incomplete",
			counts: { rejected: 2 },
		});
		expect(rejected.structuredContent).toMatchObject({
			data: [{ status: "stale" }, { status: "unmatched" }],
		});
	} finally {
		await client.close();
	}
	const next = await connect();
	try {
		expect(data(await next.callTool({ name: "list_accounts", arguments: {} }))).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ moneytree, profile }),
				expect.objectContaining({ id: existing.id, moneytree: null }),
			]),
		);
		expect(data(await next.callTool({ name: "get_balance_summary", arguments: {} }))).toMatchObject(
			{ total_yen: "530", source: "moneytree", bank_verified: false },
		);
		expect(
			await service.history(existing.id, "2026-11-01T00:00:00Z", input.as_of, 10),
		).toHaveLength(2);
		await service.recordBalance({ ...input, account_id: existing.id });
		expect((await service.summary()).source).toBe("mixed");
	} finally {
		await next.close();
	}
});

it("guards family links, stale observations, sign and concurrent daily retries", async () => {
	const a = await service.createAccount("生活", profile, moneytree);
	const other = manageBalances(createBalanceRepository(db, "other"), owner);
	const row = { account_id: a.id, moneytree, balance_yen: 10 };
	const sync = (balance_yen: number) =>
		service.syncMoneytree(input.as_of, [{ ...row, balance_yen }]);
	await expect(other.setMoneytreeLink(a.id, 0, null)).rejects.toThrow("link_conflict");
	await other.createAccount("別家族", profile, moneytree);
	expect(await other.syncMoneytree(input.as_of, [row])).toEqual([
		{ account_id: a.id, status: "unmatched" },
	]);
	expect(await sync(-10)).toMatchObject([{ status: "invalid_amount" }]);
	expect(
		await service.syncMoneytree(input.as_of, [
			{ ...row, moneytree: { ...moneytree, moneytree_account_id: 103 } },
		]),
	).toMatchObject([{ status: "unmatched" }]);
	expect(() => service.syncMoneytree(input.as_of, [row, row])).toThrow("duplicate_account");
	expect(() =>
		service.syncMoneytree(input.as_of, [row, { ...row, account_id: crypto.randomUUID() }]),
	).toThrow("duplicate_account");
	expect(() =>
		service.syncMoneytree(input.as_of, [{ ...row, source_updated_at: "2026-11-03T12:00:00Z" }]),
	).toThrow("invalid_datetime");
	await expect(service.syncMoneytree("2026-11-04T00:00:00Z", [row])).rejects.toThrow(
		"invalid_datetime",
	);
	const responses = await Promise.all([sync(10), sync(10)]);
	expect(
		responses
			.flat()
			.map((x) => x.status)
			.sort(),
	).toEqual(["already_saved", "saved"]);
	expect(await sync(11)).toMatchObject([{ status: "conflict" }]);
	expect(await service.syncMoneytree("2026-11-01T00:00:00Z", [row])).toMatchObject([
		{ status: "stale" },
	]);
	expect(await service.history(a.id, "2026-10-01T00:00:00Z", input.as_of, 10)).toMatchObject([
		{ balance_yen: 10, source: "moneytree" },
	]);
});

it("rejects unsafe link labels, credentials and invalid account classifications", async () => {
	const client = await connect();
	try {
		for (const props of [
			{ moneytree: { ...moneytree, account_nickname: "１２３-４５６７" } },
			{ moneytree: { ...moneytree, password: "fictional" } },
			{ profile: { ...profile, plan: "iDeCo" } },
		]) {
			expect(
				(
					await client.callTool({
						name: "create_account",
						arguments: { display_name: "架空", ...props },
					})
				).isError,
			).toBe(true);
		}
		expect(await service.listAccounts()).toEqual([]);
	} finally {
		await client.close();
	}
});

it("deduplicates simultaneous account creation across MCP connections and rejects key reuse for another payload", async () => {
	const a = await connect();
	const b = await connect();
	try {
		const create = (client: Client, args: Record<string, unknown>) =>
			client.callTool({ name: "create_account", arguments: args });
		const legacy = { display_name: "架空の預金" };
		const [one, two] = await Promise.all([create(a, legacy), create(b, legacy)]);
		expect(data(one)).toEqual(data(two));
		const request = { ...legacy, profile, idempotency_key: "account_0001" };
		const first = data(await create(a, request));
		expect(first.id).not.toBe(data(one).id);
		expect(data(await create(b, request))).toEqual(first);
		const conflict = await create(b, { ...request, display_name: "別の預金" });
		expect(conflict.isError).toBe(true);
		expect(conflict.structuredContent).toMatchObject({ code: "idempotency_conflict" });
		const linked = { ...request, idempotency_key: "account_0002", moneytree };
		expect(data(await create(a, linked))).toEqual(data(await create(b, linked)));
		expect(await service.listAccounts()).toHaveLength(3);
		expect(
			data(
				await a.callTool({ name: "record_balance", arguments: { account_id: first.id, ...input } }),
			),
		).toMatchObject({ balance_yen: input.balance_yen });
	} finally {
		await a.close();
		await b.close();
	}
});

it("publishes and persists only Moneytree account IDs and checks the institution independently", async () => {
	const client = await connect();
	try {
		const tools = (await client.listTools()).tools;
		for (const name of ["create_account", "set_moneytree_link", "sync_moneytree_balances"]) {
			const schema = JSON.stringify(tools.find((t) => t.name === name)?.inputSchema);
			expect(schema).toContain("moneytree_account_id");
			expect(schema).not.toContain("account_nickname");
		}
		const legacy = { institution_entity_key: "test_bank", account_nickname: "moneytree:id:101" };
		const make = (link: unknown) =>
			client.callTool({
				name: "create_account",
				arguments: { display_name: "架空の口座", moneytree: link },
			});
		const account = data(await make(legacy));
		expect(account.moneytree).toEqual(moneytree);
		const wrong = { ...moneytree, institution_entity_key: "second_bank" };
		expect((await make(wrong)).isError).toBe(true);
		const next = await service.createAccount("別口座");
		await expect(service.setMoneytreeLink(next.id, 0, wrong)).rejects.toThrow("link_conflict");
		const entry = { account_id: account.id, account_currency: "JPY", balance_yen: 12 };
		const sync = (link: unknown) =>
			client.callTool({
				name: "sync_moneytree_balances",
				arguments: { observed_at: input.as_of, entries: [{ ...entry, moneytree: link }] },
			});
		expect((await sync(wrong)).structuredContent).toMatchObject({
			data: [{ status: "unmatched" }],
		});
		expect((await sync(legacy)).structuredContent).toMatchObject({ data: [{ status: "saved" }] });
		expect((await sync(moneytree)).structuredContent).toMatchObject({
			data: [{ status: "already_saved" }],
		});
		for (const link of [
			{ ...legacy, account_nickname: "普通預金" },
			{ ...legacy, account_nickname: "12345678" },
			{ ...legacy, account_nickname: "moneytree:id:001" },
			{ ...legacy, moneytree_account_id: 102, account_nickname: "moneytree:id:103" },
			{ ...legacy, account_nickname: "moneytree:id:104", institution_account_number: "0000000" },
			...[0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, "105"].map((moneytree_account_id) => ({
				...moneytree,
				moneytree_account_id,
			})),
		])
			expect((await make(link)).isError).toBe(true);
		expect(await service.listAccounts()).toHaveLength(2);
	} finally {
		await client.close();
	}
});

it("keeps old nickname records and balances intact until an explicit versioned relink", async () => {
	const account = await service.createAccount("既存の口座");
	await service.recordBalance({ ...input, account_id: account.id });
	await db
		.prepare("UPDATE private_balance_accounts SET moneytree=? WHERE id=?")
		.bind(
			JSON.stringify({ institution_entity_key: "test_bank", account_nickname: "旧愛称" }),
			account.id,
		)
		.run();
	expect(await service.listAccounts()).toMatchObject([
		{ moneytree: null, moneytree_relink_required: true },
	]);
	const entry = { account_id: account.id, moneytree, balance_yen: 1 };
	expect(await service.syncMoneytree(input.as_of, [entry])).toMatchObject([
		{ status: "unmatched" },
	]);
	expect(await service.setMoneytreeLink(account.id, 0, moneytree)).toMatchObject({
		version: 1,
		moneytree,
	});
	expect((await service.summary()).total_yen).toBe(String(input.balance_yen));
	expect(() =>
		service.syncMoneytree(input.as_of, [
			entry,
			{
				...entry,
				account_id: crypto.randomUUID(),
				moneytree: { ...moneytree, institution_entity_key: "other_bank" },
			},
		]),
	).toThrow("duplicate_account");
});

const month = "2026-10";
const observed_at = "2026-11-03T09:00:00+09:00";
const householdPanel = familyAssets(assetStore(db, group), () => Date.parse(observed_at));
const flows = [
	{ id: 1, kind: "salary", amount: 400000 },
	{ id: 2, kind: "transfer", amount: 50000 },
	{ id: 3, kind: "investment", amount: -20000 },
	{ id: 4, kind: "living", purpose: "住居", amount: -100000 },
	{ id: 5, kind: "interest", amount: -10000 },
	{ id: 6, kind: "principal", amount: -60000 },
	{ id: 7, kind: "card_payment", amount: -80000 },
].map((r) => ({ ...r, day: "2026-10-15" }));
function batch(account_id: string, transactions = flows) {
	return {
		month,
		observed_at,
		transaction_count: transactions.length,
		summary_yen: 190000,
		accounts: [{ account_id, moneytree, account_currency: "JPY", transactions }],
	};
}
const proposal = "propose_moneytree_household";
it("keeps drafts out of actuals and includes the confirmed usage month once with optimistic confirmation", async () => {
	const c = await connect();
	try {
		const a = await service.createAccount("Bank", profile, moneytree);
		const send = () => c.callTool({ name: proposal, arguments: batch(a.id) });
		expect(data(await send())).toMatchObject({ state: "calculated", unresolved: 0 });

		expect(data(await send()).state).toBe("already_calculated");
		const row = async () => (await householdPanel.web()).household[0];
		expect(await row()).toMatchObject({
			version: 1,
			result: { savings: 210000, rate: "52.5" },
			available: "150000",
			direct: [{ name: "住居", yen: 100000 }],
			draft: {
				needsReview: false,
				summaryGap: 0,
				income: 400000,
				consumption: 190000,
				principal: 60000,
				excluded: 2,
				cardPayments: 80000,
			},
		});
		expect(await assetStore(db, "another").household()).toEqual([]);
		expect(JSON.stringify(await householdPanel.load())).not.toContain("400000");
		expect(JSON.stringify(await send())).not.toContain("400000");
		const entry = { key: "x", shop: "example", yen: 30000, day: "2026-10-03" };
		const card = { month, version: 0, source: "PayPay", complete: true, entries: [entry] };
		await householdPanel.saveSpending(card);
		expect((await row())?.draft?.consumption).toBe(190000);
		const answer = await consult(householdPanel, "household", "");
		expect(answer).toContain("消費支出190,000円");
		expect(answer).toContain("貯蓄率は52.5%");
		expect(answer).toContain("カード引落 80,000円");
		expect(answer).toContain("合計30,000円");
		const feed = reportSource(assetStore(db, group), () => Date.parse("2026-11-15T08:00:00+09:00"));
		expect((await feed.notes("2026-11-15", false)).report).toBe("");
		await householdPanel.change("owner", {
			type: "settings",
			version: 0,
			goal: null,
			report: true,
			weekly: false,
		});
		const report = (await feed.notes("2026-11-15", false)).report;
		expect(report).toContain("消費支出190,000円");
		expect(report).toContain("住居 100,000円");
		expect(report).not.toMatch(/example|PayPay|30,000円/);
		expect(await consult(householdPanel, "spending", "")).toContain("住居 100,000円");
		const line = lineFinance(householdPanel);
		const input = financeText("先月の家計案");
		expect(input).toBeUndefined();
		const ask = () => line.text("draft", "", undefined, "test");
		const preview = await ask();
		expect(preview.text).toContain("190,000円");
		if (!preview.draft) throw Error("missing preview");
		await householdPanel.saveSpending({ ...card, version: 1, entries: [{ ...entry, yen: 40000 }] });
		expect((await row())?.consumption).toBe(190000);
		expect(preview.text).toContain("住居 100,000円");
		const expired = await line.choose(
			{
				type: "change",
				summary: "old",
				change: {
					type: "household",
					month,
					version: 1,
					income: 400000,
					consumption: 140000,
					principal: 60000,
				},
			},
			"save",
			"owner",
		);
		expect(expired.text).toContain("別の更新");
		expect((await line.choose(preview.draft, "save", "owner")).text).toContain("登録しました");
		expect((await line.choose(preview.draft, "save", "owner")).text).toContain("別の更新");
		expect((await row())?.direct).toEqual([{ name: "住居", yen: 100000 }]);
		expect(await row()).toMatchObject({ available: "150000", consumption: 190000, version: 2 });
		expect((await row())?.draft).toBeUndefined();
		expect(data(await send()).state).toBe("already_recorded");
		expect((await row())?.consumption).toBe(190000);
	} finally {
		await c.close();
	}
});
it("rejects incomplete, unrelated, duplicate, malformed and stale Moneytree imports", async () => {
	const c = await connect();
	try {
		const a = await service.createAccount("Bank", profile, moneytree);
		const base = batch(a.id);
		const bad = [
			batch(a.id, [{ id: 8, kind: "salary", purpose: "住居", day: "2026-10-01", amount: 1 }]),
			batch(a.id, [{ id: 9, kind: "living", purpose: "private", day: "2026-10-01", amount: -1 }]),
			batch(crypto.randomUUID()),
			batch(a.id, [...flows, ...flows]),
			batch(a.id, [{ id: 8, kind: "salary", day: "2026-10-01", amount: -1 }]),
			{ ...base, transaction_count: 1 },
			{ ...base, observed_at: "2026-11-01T00:00:00Z" },
			{
				...base,
				accounts: [
					{
						...base.accounts[0],
						moneytree: {
							institution_entity_key: moneytree.institution_entity_key,
							account_nickname: `moneytree:id:${moneytree.moneytree_account_id}`,
						},
					},
				],
			},
			{ ...base, month: "2026-11" },
			{ ...base, description: "private" },
			{ ...base, accounts: [{ ...base.accounts[0], account_currency: "USD" }] },
			{
				...base,
				accounts: [{ ...base.accounts[0], moneytree: { ...moneytree, moneytree_account_id: 12 } }],
			},
			{ ...base, accounts: [...base.accounts, ...base.accounts] },
		];
		for (const args of bad)
			expect((await c.callTool({ name: proposal, arguments: args })).isError).toBe(true);
		expect(await assetStore(db, group).household()).toEqual([]);
		const send = () => c.callTool({ name: proposal, arguments: base });
		expect(data(await send()).state).toBe("calculated");
		const old = await householdPanel.web();
		expect(old.household[0]?.draft).toBeDefined();
		await service.createAccount("second", profile, { ...moneytree, moneytree_account_id: 202 });
		expect((await send()).isError).toBe(true);
		expect((await householdPanel.web()).household[0]?.draft).toBeUndefined();
		const next = familyAssets(assetStore(db, group), () => Date.parse("2026-12-02T09:00:00+09:00"));
		expect((await next.web()).household[1]).toMatchObject({
			consumption: 190000,
			available: "150000",
		});
		expect(
			await householdPanel.change("owner", {
				type: "household",
				income: 1,
				consumption: 1,
				month,
				version: 1,
				fromBank: true,
			}),
		).toBe("conflict");
	} finally {
		await c.close();
	}
});

it("leaves ambiguous deposits and repayments for review and protects manual edits", async () => {
	const c = await connect();
	try {
		const a = await service.createAccount("Bank", profile, moneytree);
		const args = {
			...batch(
				a.id,
				[200, -1300].map((amount, i) => ({
					id: i + 1,
					kind: "unknown",
					amount,
					day: "2026-10-05",
				})),
			),
			summary_yen: null,
		};
		const send = () => c.callTool({ name: proposal, arguments: args });
		expect(data(await send())).toMatchObject({
			state: "pending",
			unresolved: 2,
			summary_available: false,
		});
		const line = lineFinance(householdPanel);
		const preview = await line.text("draft", "先月の家計案", undefined, "test");
		expect(preview.text).toContain("入金200円、出金1,300円");
		expect(preview.draft).toBeUndefined();
		expect((await householdPanel.web()).household[0]).toMatchObject({
			draft: { needsReview: true, summaryGap: null, principal: 0 },
			result: null,
		});
		await householdPanel.change("owner", {
			type: "household",
			month,
			version: 1,
			fromBank: true,
			income: null,
			consumption: 300,
			principal: 1000,
		});
		expect(data(await send()).state).toBe("already_recorded");
		expect((await householdPanel.web()).household[0]).toMatchObject({
			income: null,
			consumption: 300,
			principal: 1000,
			result: null,
		});
	} finally {
		await c.close();
	}
});

it("accepts an idle linked deposit and replaces only the prior draft from an older read", async () => {
	const c = await connect();
	try {
		const first = await service.createAccount("First", profile, moneytree);
		const link = { ...moneytree, moneytree_account_id: 213 };
		const second = await service.createAccount("Second", profile, link);
		const payload = batch(first.id);
		payload.accounts.unshift({
			account_id: second.id,
			moneytree: link,
			account_currency: "JPY",
			transactions: [],
		});
		const send = () => c.callTool({ name: proposal, arguments: payload });
		expect(data(await send()).state).toBe("calculated");
		payload.observed_at = "2026-11-03T12:30:00+09:00";
		payload.summary_yen = 312;
		expect(data(await send()).state).toBe("calculated");
		payload.observed_at = observed_at;
		expect((await send()).isError).toBe(true);
		expect((await householdPanel.web()).household[0]).toMatchObject({
			version: 2,
			draft: { accounts: 2, summary: 312 },
		});
	} finally {
		await c.close();
	}
});

it("maps only the verified MCP email to its own LINE identity and keeps distinct subject owners", async () => {
	const first = `U${"1".repeat(32)}`;
	const second = `U${"2".repeat(32)}`;
	const verify = createMcpAuthenticator(
		{
			...config,
			members: [
				{ email: config.email, line_user_id: first },
				{ email: "second@example.test", line_user_id: second },
				{ email: "unlinked@example.test" },
			],
		},
		jwks,
	);
	expect(await verify(await token())).toEqual({ owner, lineUserId: first });
	expect(await verify(await token({ email: "second@example.test", subject: "two" }))).toEqual({
		owner: JSON.stringify([issuer, "two"]),
		lineUserId: second,
	});
	expect(
		await verify(await token({ email: "unlinked@example.test", subject: "unlinked" })),
	).toEqual({ owner: JSON.stringify([issuer, "unlinked"]) });
	for (const options of [
		{ email: "unknown@example.test" },
		{ audience: "web" },
		{ wrongKey: true },
		{ expired: true },
	])
		await expect(verify(await token(options))).rejects.toThrow();
});
