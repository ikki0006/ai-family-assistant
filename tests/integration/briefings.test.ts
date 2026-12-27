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
	await runInDurableObject(ns.get(ns.idFromName(crypto.randomUUID())), async (_, state) => {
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
import { SessionConversationStore } from "../../src/infrastructure/memory/session-conversation-store";
import { modelText } from "./gemini-fixtures";
it("links a permitted proposal once and suppresses repeats across queue redelivery", async () => {
	await runInDurableObject(ns.get(ns.idFromName(crypto.randomUUID())), async (instance, state) => {
		const group = `C${"d".repeat(32)}`;
		const tick = Date.parse("2030-03-01T10:00:00+09:00");
		const clock = vi.spyOn(Date, "now").mockReturnValue(tick);
		const original = globalThis.fetch;
		const run = vi.fn(async () => modelText('{"index":0,"hint":"discuss"}'));
		const queue = vi.fn();
		Object.defineProperty(instance, "env", {
			configurable: true,
			value: {
				DB: db,
				LINE_ALLOWED_GROUP_ID: group,
				AI: { gateway: () => ({ run }) },
				AI_GATEWAY_ID: "test",
				LINE_CHANNEL_ACCESS_TOKEN: "test",
				JOBS_QUEUE: { send: queue },
			},
		});
		const store = new SessionConversationStore(state.storage.sql, instance.sessions);
		const sent = vi.fn(async () => Response.json({ sentMessages: [{ id: "line" }] }));
		globalThis.fetch = sent;
		try {
			await store.append(
				{
					id: "source",
					day: "2030-03-01",
					occurredAt: tick - 7200000,
					role: "user",
					text: "予約しよう",
					speaker: "a",
				},
				"id",
				tick,
			);
			store.threads.link("source", "topic");
			const batch = await store.memoryBatch(store.claimMemory(tick, true) ?? "", tick);
			if (!batch) throw Error();
			await store.completeMemory(batch, "予約", {
				title: "旅行",
				status: "active",
				nextAction: { action: "宿を予約する", owner: null, source: "source", revisitAt: tick },
			});
			await instance.scheduleBriefings(tick);
			expect(queue).toHaveBeenCalledWith({ type: "briefing", groupId: group, tick });
			await instance.runBriefings(tick);
			await instance.runBriefings(tick);
			expect(store.threads.anchor("line")).toBe("topic");
			expect(store.threads.needsApproval("topic")).toBe(true);
			clock.mockReturnValue(tick + 3600000);
			await instance.runBriefings(tick + 3600000);
			expect(run).toHaveBeenCalledOnce();
			expect(sent).toHaveBeenCalledOnce();
			expect(store.outgoing("line", tick)).toContain("宿を予約する");
		} finally {
			globalThis.fetch = original;
			clock.mockRestore();
		}
	});
});
