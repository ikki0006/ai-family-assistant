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
it("keeps drafts private, reuses a link on retry and erases descendants on source deletion", async () => {
	await runInDurableObject(ns.get(ns.idFromName(crypto.randomUUID())), async (_, state) => {
		const sql = state.storage.sql;
		const { jobs } = new ThreadRepository(sql);
		sql.exec("INSERT INTO threads(id,created_at,last_message_at) VALUES ('topic',?,?)", due, due);
		function start(source: string, update?: { key: string; version: number }) {
			sql.exec("INSERT INTO thread_sources(message_id,thread) VALUES (?,'topic')", source);
			const request = {
				...plan,
				days: 1,
				steps: [{ kind: "lists" as const }],
				...(update ? { update } : {}),
			};
			expect(jobs.create("topic", source, request, due)).toContain("引き受け");
			const row = sql
				.exec<{ id: string }>("SELECT id FROM research_jobs WHERE source=?", source)
				.one();
			const job = jobs.claim(row.id, 1, due);
			if (!job) throw Error();
			return job;
		}
		const first = start("a");
		const doc = jobs.documents.stage(first);
		expect(jobs.documents.get(first.id)).toBeUndefined();
		expect(jobs.documents.latest(doc.key)).toBeUndefined();
		expect(jobs.documents.stage(first)).toEqual(doc);
		jobs.finish(first, "初稿", due);
		expect(jobs.documents.target("other", doc)).toBeUndefined();
		expect(
			jobs.documents.target(first.thread, { ...doc, parent: "deleted-parent" }),
		).toBeUndefined();
		expect(jobs.documents.target(first.thread, doc)?.markdown).toBe("初稿");
		const next = start("b", doc);
		const stale = start("c", doc);
		jobs.documents.stage(next);
		expect(jobs.documents.latest(doc.key)?.revision).toBe(1);
		jobs.finish(next, "改稿", due);
		expect(() => jobs.documents.stage(stale)).toThrow();
		expect(jobs.documents.latest(doc.key)?.revision).toBe(2);
		sql.exec("DELETE FROM thread_sources WHERE message_id='a'");
		expect(jobs.documents.latest(doc.key)).toBeUndefined();
		expect(jobs.list().some((row) => row.last)).toBe(false);
	});
});
