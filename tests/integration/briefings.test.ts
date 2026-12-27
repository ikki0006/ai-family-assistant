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
