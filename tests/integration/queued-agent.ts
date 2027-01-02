import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { vi } from "vitest";
import memory from "../../migrations/0005_long_term_memories.sql?raw";
import profiles from "../../migrations/0007_family_profiles.sql?raw";
import type { Bindings } from "../../src/bootstrap/create-app";
import type { FamilyConversationAgent } from "../../src/bootstrap/family-conversation-agent";

export async function prepareConversationDb(db: D1Database) {
	for (const sql of [memory, profiles]) await db.exec(sql.replaceAll("\n", " "));
}

export async function withConversation(
	bindings: Bindings,
	fetcher: typeof fetch,
	exercise: (active: Bindings) => Promise<void>,
) {
	const ns = (env as unknown as { CONVERSATIONS: DurableObjectNamespace<FamilyConversationAgent> })
		.CONVERSATIONS;
	await runInDurableObject(ns.get(ns.idFromName(crypto.randomUUID())), async (instance) => {
		Object.defineProperty(instance, "env", { configurable: true, value: bindings });
		const original = globalThis.fetch;
		globalThis.fetch = fetcher;
		try {
			await exercise({
				...bindings,
				CONVERSATIONS: { idFromName: vi.fn(), get: vi.fn().mockReturnValue(instance) },
			});
		} finally {
			globalThis.fetch = original;
		}
	});
}
