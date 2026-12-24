import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import type { FamilyConversationAgent } from "../../src/bootstrap/family-conversation-agent";
import { day } from "../../src/domain/jobs/research";
import { ThreadRepository } from "../../src/infrastructure/memory/thread-repository";

const { CONVERSATIONS: ns } = env as unknown as {
	CONVERSATIONS: DurableObjectNamespace<FamilyConversationAgent>;
};
const plan = { goal: "架空の催し", query: "催し", at: "2030-06-01T12:00:00+09:00", days: 3 };
const due = Date.parse(plan.at);
async function fixture(test: (repo: ThreadRepository) => void) {
	await runInDurableObject(ns.get(ns.idFromName(crypto.randomUUID())), async (_, state) => {
		const sql = state.storage.sql;
		const repo = new ThreadRepository(sql);
		sql.exec(
			"INSERT INTO threads(id,created_at,last_message_at) VALUES ('topic',?,?)",
			due - 200 * day,
			due - 200 * day,
		);
		sql.exec("INSERT INTO thread_sources(message_id,thread) VALUES ('source','topic')");
		expect(repo.jobs.create("other", "source", plan, due - day)).not.toContain("予約しました");
		expect(repo.jobs.create("topic", "source", plan, due - day)).toContain("予約しました");
		test(repo);
	});
}
it("pins the topic, skips missed cycles and fences late workers after cancellation", () =>
	fixture((repo) => {
		const jobs = repo.jobs;
		repo.pruneThreads(due);
		expect(jobs.list()).toHaveLength(1);
		expect(jobs.due(due - 1)).toEqual([]);
		const row = jobs.due(due)[0];
		if (!row) throw Error();
		const claim = jobs.claim(row.id, row.version, due);
		if (!claim) throw Error();
		expect(jobs.claim(row.id, row.version, due)).toBeUndefined();
		jobs.finish(claim, "変化なし", due + day);
		expect(jobs.history(row.id)).toEqual([{ at: due + day, outcome: "quiet" }]);
		expect(jobs.list()[0]).toMatchObject({ remaining: 1, due: due + 2 * day });
		expect(jobs.cancel(row.id, row.version)).toBe(false);
		const active = jobs.claim(row.id, claim.version + 1, due + 2 * day);
		if (!active) throw Error();
		expect(jobs.cancel(active.id, active.version)).toBe(true);
		expect(jobs.stage(active, "late")).toBe(false);
		jobs.finish(active, "late", due + 2 * day);
		expect(jobs.list()[0]?.status).toBe("cancelled");
		repo.pruneThreads(due + 3 * day);
		expect(jobs.list()).toEqual([]);
		expect(jobs.history(row.id)).toEqual([]);
	}));
it("recovers an expired lease and honours unsend while delivery is pending", () =>
	fixture((repo) => {
		const first = repo.jobs.list()[0];
		if (!first) throw Error();
		const a = repo.jobs.claim(first.id, first.version, due);
		if (!a) throw Error();
		expect(repo.jobs.stage(a, "result")).toBe(true);
		const b = repo.jobs.claim(a.id, a.version, due + 300000);
		if (!b) throw Error();
		expect(b.pending).toBe("result");
		expect(repo.jobs.stage(a, "stale")).toBe(false);
		repo.invalidateSource("source");
		expect(repo.jobs.stage(b, "stale")).toBe(false);
		expect(repo.jobs.list()).toEqual([]);
	}));
it("keeps an independent MCP job on LINE unsend and rejects replay after explicit topic deletion", () =>
	fixture((repo) => {
		const before = repo.get("topic");
		const mcp = repo.jobs.register("digest", "topic", plan, due - day);
		expect(repo.get("topic")?.version).toBeGreaterThan(before?.version ?? 0);
		repo.invalidateSource("source");
		expect(repo.jobs.list().map((j) => j.id)).toEqual([mcp.id]);
		repo.remove("topic");
		expect(repo.jobs.list()).toEqual([]);
		expect(() => repo.jobs.register("digest", undefined, plan, due - day)).toThrow(
			"Deleted request",
		);
		const another = repo.jobs.register("other", undefined, plan, due - day);
		repo.remove(another.thread);
		expect(() => repo.jobs.register("other", undefined, plan, due - day)).toThrow(
			"Deleted request",
		);
	}));
