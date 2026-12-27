import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, expect, it, vi } from "vitest";
import migration from "../../migrations/0015_family_briefings.sql?raw";
import { deliverBriefings } from "../../src/application/proactive/deliver";
import type { FamilyConversationAgent } from "../../src/bootstrap/family-conversation-agent";
import { defaults } from "../../src/domain/proactive/schedule";
import { FamilyDeliveries } from "../../src/infrastructure/memory/delivery-log";
import { briefingSettings } from "../../src/infrastructure/persistence/d1/briefings";
const { DB: db, CONVERSATIONS: ns } = env as unknown as {
	DB: D1Database;
	CONVERSATIONS: DurableObjectNamespace<FamilyConversationAgent>;
};
beforeAll(async () => {
	await db.exec(migration.replaceAll("\n", " "));
});
it("bounds settings writes to one group and rejects stale edits", async () => {
	const repo = briefingSettings(db, "family");
	expect(await repo.save({ ...defaults, limit: 1 })).toBe(true);
	expect(await repo.save(defaults)).toBe(false);
	expect(await repo.save({ ...defaults, version: 1, limit: 3 })).toBe(true);
	expect(await repo.save({ ...defaults, version: 1 })).toBe(false);
	expect(await repo.load()).toMatchObject({ limit: 3, version: 2 });
	expect(await briefingSettings(db, "other").load()).toEqual(defaults);
});
it("reserves once across retries after unknown LINE delivery, even across restarts", async () => {
	await runInDurableObject(ns.get(ns.newUniqueId()), async (_, state) => {
		const now = Date.parse("2030-01-01T08:00:00+09:00");
		const send = vi.fn().mockRejectedValueOnce(Error("timeout"));
		const run = () =>
			deliverBriefings(
				now,
				briefingSettings(db, "retry"),
				new FamilyDeliveries(state.storage.sql),
				(fn) => fn(),
				async () => ({ current: async () => true, send }),
				() => now,
			);
		await expect(run()).rejects.toThrow("timeout");
		await run();
		expect(send).toHaveBeenCalledOnce();
	});
});
import { createWeb } from "../../src/bootstrap/web";
import { webRouter } from "../../src/presentation/router/web";
it("requires an authenticated same-origin family write and a valid five-minute slot", async () => {
	const web = createWeb({
		DB: db,
		ASSETS: { fetch },
		LINE_ALLOWED_GROUP_ID: `C${"a".repeat(32)}`,
		WEB_ACCESS_TEAM: "team",
		WEB_ACCESS_EMAILS: "a@b.invalid",
		WEB_ACCESS_AUD: "web",
	});
	if (!web) throw Error();
	const app = webRouter({ ...web, verify: async () => ({ owner: "member" }) });
	const url = "https://example.invalid/api/briefings";
	const headers = {
		"Cf-Access-Jwt-Assertion": "test",
		"Content-Type": "application/json",
		"X-Family-Request": "1",
		Origin: "https://example.invalid",
	};
	const post = (morningAt: string, origin = headers.Origin) =>
		app.request(url, {
			method: "POST",
			headers: { ...headers, Origin: origin },
			body: JSON.stringify({ ...defaults, morningAt }),
		});
	expect((await app.request(url)).status).toBe(401);
	expect((await post("08:00", "https://other.invalid")).status).toBe(403);
	expect((await post("23:59")).status).toBe(400);
	expect((await post("08:05")).status).toBe(200);
	expect((await post("08:15")).status).toBe(409);
	expect(await (await app.request(url, { headers })).json()).toMatchObject({
		settings: { morningAt: "08:05", version: 1 },
	});
});
