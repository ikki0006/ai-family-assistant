import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import { resolveResearchChoice } from "../../src/application/jobs/approve-research";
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
		expect(jobs.reports.revision(doc.key, 1)).toBeUndefined();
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
		expect(jobs.reports.result(first.id, first.version + 1)).toEqual({
			locator: doc.key,
			revision: 1,
			body: "初稿",
		});
		expect(jobs.reports.result(next.id, next.version + 1)).toEqual({
			locator: doc.key,
			revision: 2,
			body: "改稿",
		});
		expect(new ThreadRepository(sql).jobs.reports.revision(doc.key, 2)?.markdown).toBe("改稿");
		sql.exec("DELETE FROM thread_sources WHERE message_id='a'");
		expect(jobs.documents.latest(doc.key)).toBeUndefined();
		expect(jobs.list().some((row) => row.last)).toBe(false);
		expect(jobs.reports.revision(doc.key, 1)).toBeUndefined();
		expect(jobs.reports.revision(doc.key, 2)).toBeUndefined();
		expect(jobs.reports.result(next.id, next.version + 1)?.body).toBeNull();
	});
});

it("retains distinct periodic results, with no draft on retries or duplicate completion", () =>
	fixture((repo) => {
		const jobs = repo.jobs;
		const row = jobs.list()[0];
		if (!row) throw Error();
		const first = jobs.claim(row.id, row.version, due);
		if (!first) throw Error();
		jobs.finish(first, "前回", due);
		jobs.finish(first, "重複", due);
		const second = jobs.claim(first.id, first.version + 1, due + day);
		if (!second) throw Error();
		jobs.stage(second, "今回");
		jobs.fail(second, due + day);
		expect(jobs.reports.result(first.id, first.version + 1)?.body).toBe("前回");
		expect(jobs.reports.result(second.id, second.version + 1)?.body).toBeNull();
		const retry = jobs.claim(second.id, second.version + 1, due + day + 300000);
		if (!retry?.pending) throw Error();
		jobs.finish(retry, retry.pending, due + day + 300000);
		expect(jobs.reports.result(first.id, first.version + 1)?.body).toBe("前回");
		expect(jobs.reports.result(retry.id, retry.version + 1)?.body).toBe("今回");
		repo.invalidateSource("source");
		expect(jobs.reports.result(first.id, first.version + 1)).toBeUndefined();
	}));

function retryImport(sql: SqlStorage) {
	sql.exec("DELETE FROM schema_steps WHERE name='published-editions'");
	return new ThreadRepository(sql).jobs;
}
function legacyReport(sql: SqlStorage, n: number) {
	sql.exec(
		"INSERT INTO research_jobs(id,thread,goal,query,due,remaining,status,available,last,checked,version,workflow) VALUES(?,'topic','資料','',0,0,'completed',0,?,1,3,?)",
		`j${n}`,
		`本文${n}`,
		JSON.stringify({ steps: [], results: [] }),
	);
	sql.exec("INSERT INTO job_documents(job,locator,revision) VALUES(?,?,1)", `j${n}`, `doc${n}`);
}

it("migrates live reports in bounded batches and never restores a deleted source", async () => {
	await runInDurableObject(ns.get(ns.idFromName(crypto.randomUUID())), async (_, state) => {
		const sql = state.storage.sql;
		const { jobs } = new ThreadRepository(sql);
		sql.exec("INSERT INTO threads(id,created_at,last_message_at) VALUES ('topic',1,1)");
		for (let n = 1; n <= 27; n++) legacyReport(sql, n);
		expect(jobs.documents.latest("doc27")).toBeUndefined();
		// Simulate a database with one published batch and two outstanding records.
		sql.exec(
			"INSERT INTO document_revisions SELECT d.locator,d.revision,d.job,j.version,NULL,j.checked,j.goal,j.last FROM job_documents d JOIN research_jobs j ON j.id=d.job ORDER BY j.rowid LIMIT 25",
		);
		expect(sql.exec("SELECT count(*) AS n FROM document_revisions").one().n).toBe(25);
		expect(jobs.reports.revision("doc25", 1)?.markdown).toBe("本文25");
		expect(jobs.reports.revision("doc26", 1)).toBeUndefined();
		sql.exec("DELETE FROM research_jobs WHERE id IN ('j1','j26')");
		sql.exec("CREATE TABLE report_migration(id INTEGER PRIMARY KEY,cursor INTEGER,done INTEGER)");
		sql.exec("INSERT INTO report_migration VALUES(1,25,0)");
		const resumed = retryImport(sql);
		expect(resumed.documents.latest("doc27")?.markdown).toBe("本文27");
		expect(sql.exec("SELECT 1 FROM sqlite_master WHERE name='report_migration'").toArray()).toEqual(
			[],
		);
		expect(
			sql.exec("SELECT 1 FROM schema_steps WHERE name='published-editions'").toArray(),
		).toHaveLength(1);
		expect(new ThreadRepository(sql).jobs.reports.revision("doc27", 1)?.markdown).toBe("本文27");
		expect(retryImport(sql).reports.revision("doc27", 1)?.markdown).toBe("本文27");
		expect(resumed.reports.revision("doc1", 1)).toBeUndefined();
		expect(resumed.reports.revision("doc26", 1)).toBeUndefined();
		expect(resumed.reports.revision("doc27", 1)?.markdown).toBe("本文27");
		expect(sql.exec("SELECT count(*) AS n FROM document_revisions").one().n).toBe(25);
		expect(sql.exec("SELECT count(*) AS n FROM documents").one().n).toBe(25);
	});
});

it("migrates only the last known periodic result and pauses on mismatches", async () => {
	await runInDurableObject(ns.get(ns.idFromName(crypto.randomUUID())), async (_, state) => {
		const sql = state.storage.sql;
		const { jobs } = new ThreadRepository(sql);
		sql.exec("INSERT INTO threads(id,created_at,last_message_at) VALUES ('topic',1,1)");
		sql.exec(
			"INSERT INTO research_jobs(id,thread,goal,query,due,remaining,status,available,last,checked,version) VALUES('recur','topic','催し','',0,0,'completed',0,'最終',20,6)",
		);
		sql.exec(
			"INSERT INTO research_runs VALUES('recur',3,10,'reported'),('recur',5,20,'quiet'),('recur',6,30,'retry')",
		);
		legacyReport(sql, 1);
		sql.exec("INSERT INTO document_revisions VALUES('doc1',1,'j1',3,NULL,1,'資料','不一致')");
		const pending = retryImport(sql);
		expect(pending.list("topic").map((job) => job.id)).toContain("recur");
		expect(pending.reports.result("recur", 5)?.body).toBe("最終");
		expect(
			sql.exec("SELECT 1 FROM schema_steps WHERE name='published-editions'").toArray(),
		).toHaveLength(0);
		expect(sql.exec("SELECT last FROM research_jobs WHERE id='j1'").one().last).toBe("本文1");
		expect(
			sql.exec("SELECT markdown FROM document_revisions WHERE source_job='j1'").one().markdown,
		).toBe("不一致");
		sql.exec("UPDATE document_revisions SET markdown='本文1' WHERE source_job='j1'");
		new ThreadRepository(sql);
		expect(jobs.documents.get("j1")?.markdown).toBe("本文1");
		expect(jobs.documents.latest("doc1")?.markdown).toBe("本文1");
		expect(jobs.reports.revision("doc1", 1)?.markdown).toBe("本文1");
		expect(jobs.reports.result("recur", 3)?.body).toBeNull();
		expect(jobs.reports.result("recur", 5)?.body).toBe("最終");
		expect(jobs.reports.result("recur", 6)?.body).toBeNull();
	});
});

it("publishes exactly once after a delivery retry, and keeps only filed revisions on expiry", async () => {
	await runInDurableObject(ns.get(ns.idFromName(crypto.randomUUID())), async (_, state) => {
		const sql = state.storage.sql;
		const repo = new ThreadRepository(sql);
		const { jobs } = repo;
		sql.exec("INSERT INTO threads(id,created_at,last_message_at) VALUES ('topic',1,1)");
		legacyReport(sql, 1);
		retryImport(sql);
		const { id } = jobs.register(
			"draft",
			"topic",
			{ ...plan, days: 1, steps: [{ kind: "lists" }] },
			due,
		);
		const first = jobs.claim(id, 1, due);
		if (!first) throw Error();
		jobs.stage(first, "結果");
		const doc = jobs.documents.stage(first);
		jobs.fail(first, due);
		expect(jobs.reports.revision(doc.key, 1)).toBeUndefined();
		expect(jobs.documents.get(id)).toBeUndefined();
		const retry = jobs.claim(id, first.version + 1, due + 300000);
		if (!retry?.pending) throw Error();
		expect(jobs.documents.stage(retry)).toEqual(doc);
		jobs.finish(retry, retry.pending, due + 300000);
		jobs.finish(first, "古い結果", due + 300000);
		expect(jobs.reports.revision(doc.key, 1)?.markdown).toBe("結果");
		expect(jobs.reports.result(id, retry.version + 1)?.body).toBe("結果");
		sql.exec("INSERT INTO spaces VALUES('s','架空の展示',1)");
		sql.exec("UPDATE documents SET space='s' WHERE locator=?", doc.key);
		repo.pruneThreads(due + day);
		expect(jobs.list()).toEqual([]);
		expect(jobs.reports.revision("doc1", 1)).toBeUndefined();
		expect(jobs.reports.revision(doc.key, 1)?.markdown).toBe("結果");
	});
});

it("preserves the last legacy body if a periodic job runs before its migration batch", async () => {
	await runInDurableObject(ns.get(ns.idFromName(crypto.randomUUID())), async (_, state) => {
		const sql = state.storage.sql;
		const { jobs } = new ThreadRepository(sql);
		sql.exec("INSERT INTO threads(id,created_at,last_message_at) VALUES ('topic',1,1)");
		sql.exec(
			"INSERT INTO research_jobs(id,thread,goal,query,due,remaining,status,available,last,checked,version) VALUES('early','topic','催し','',?,1,'scheduled',?,'前回の結果',20,4)",
			due,
			due,
		);
		sql.exec("INSERT INTO research_runs VALUES('early',3,20,'reported')");
		// Model the old schema and its dependent triggers during an interrupted rollout.
		sql.exec("CREATE VIEW latest_periodic_results AS SELECT id AS job,last FROM research_jobs");
		sql.exec(
			"CREATE TRIGGER preserve_periodic_result BEFORE UPDATE OF last ON research_jobs BEGIN SELECT job FROM latest_periodic_results; END",
		);
		sql.exec("CREATE VIEW completed_reports AS SELECT job FROM job_documents");
		sql.exec("CREATE VIEW verified_reports AS SELECT * FROM completed_reports");
		sql.exec("CREATE VIEW web_editions AS SELECT * FROM completed_reports");
		sql.exec("DROP TRIGGER publish_research_result");
		sql.exec(
			"CREATE TRIGGER publish_research_result AFTER INSERT ON research_runs BEGIN SELECT job FROM completed_reports; END",
		);
		retryImport(sql);
		expect(
			sql
				.exec(
					"SELECT name FROM sqlite_master WHERE name IN ('preserve_periodic_result','latest_periodic_results','completed_reports','verified_reports','web_editions')",
				)
				.toArray(),
		).toEqual([]);
		const job = jobs.claim("early", 4, due);
		if (!job) throw Error();
		jobs.finish(job, "新しい結果", due);
		expect(new ThreadRepository(sql).jobs.reports.result("early", 3)?.body).toBe("前回の結果");
		expect(jobs.reports.result("early", 3)?.body).toBe("前回の結果");
		expect(jobs.reports.result("early", job.version + 1)?.body).toBe("新しい結果");
	});
});

function publish(
	repo: ThreadRepository,
	sql: SqlStorage,
	source: string,
	update?: { key: string; version: number },
) {
	const jobs = repo.jobs;
	sql.exec("INSERT INTO thread_sources(message_id,thread) VALUES (?,'topic')", source);
	const request = {
		...plan,
		days: 1,
		steps: [{ kind: "lists" as const }],
		...(update ? { update } : {}),
	};
	expect(jobs.create("topic", source, request, due)).toContain("引き受け");
	const { id } = sql
		.exec<{ id: string }>("SELECT id FROM research_jobs WHERE source=?", source)
		.one();
	const job = jobs.claim(id, 1, due);
	if (!job) throw Error();
	const ref = jobs.documents.stage(job);
	jobs.finish(job, source, due);
	return { ...ref, source: id };
}

it("files all versions, preserves earlier revisions on unsend, and erases descendants after expiry", async () => {
	await runInDurableObject(ns.get(ns.idFromName(crypto.randomUUID())), async (_, state) => {
		const sql = state.storage.sql;
		const repo = new ThreadRepository(sql);
		const spaces = repo.jobs.spaces;
		sql.exec("INSERT INTO threads(id,created_at,last_message_at) VALUES ('topic',1,1)");
		const first = publish(repo, sql, "first");
		const stamp = spaces.stamp();
		const second = publish(repo, sql, "second", first);
		expect(
			spaces.apply(
				{ kind: "file", key: first.key, source: first.source, destination: { title: "資料" } },
				stamp,
				due,
			),
		).toBe(false);
		expect(
			spaces.apply(
				{ kind: "file", key: first.key, source: second.source, destination: { title: "資料" } },
				spaces.stamp(),
				due,
			),
		).toBe(true);
		const third = publish(repo, sql, "third", second);
		expect(spaces.document(first.key)).toMatchObject({ count: 3, space: "資料", version: 3 });
		repo.invalidateSource("third");
		expect(repo.jobs.reports.revision(first.key, third.version)).toBeUndefined();
		expect(spaces.document(first.key)?.count).toBe(2);
		repo.pruneThreads(due);
		expect(repo.jobs.list()).toEqual([]);
		expect(repo.jobs.reports.revision(first.key, 2)?.markdown).toBe("second");
		repo.invalidateSource("first");
		expect(spaces.document(first.key)).toBeUndefined();
		expect(sql.exec("SELECT * FROM revision_sources").toArray()).toEqual([]);
	});
});

it("deleting a topic also erases its filed documents but leaves other spaces intact", async () => {
	await runInDurableObject(ns.get(ns.idFromName(crypto.randomUUID())), async (_, state) => {
		const sql = state.storage.sql;
		const repo = new ThreadRepository(sql);
		const spaces = repo.jobs.spaces;
		sql.exec("INSERT INTO threads(id,created_at,last_message_at) VALUES ('topic',1,1)");
		const first = publish(repo, sql, "first");
		spaces.apply(
			{ kind: "file", key: first.key, source: first.source, destination: { title: "資料" } },
			spaces.stamp(),
			due,
		);
		const dest = spaces.named("資料");
		if (!dest) throw Error();
		const other = publish(repo, sql, "other");
		spaces.apply(
			{ kind: "file", key: other.key, source: other.source, destination: { title: "別の資料" } },
			spaces.stamp(),
			due,
		);
		expect(spaces.apply({ kind: "deleteSpace", key: dest.id }, spaces.stamp(), due)).toBe(true);
		expect(repo.jobs.documents.latest(first.key)).toBeUndefined();
		expect(repo.jobs.documents.latest(other.key)?.markdown).toBe("other");
		expect(new ThreadRepository(sql).jobs.documents.latest(first.key)).toBeUndefined();
		expect(spaces.document(first.key)).toBeUndefined();
		repo.remove("topic");
		expect(spaces.document(other.key)).toBeUndefined();
		expect(spaces.named("別の資料")?.count).toBe(0);
	});
});

it("paginates requests and per-run results across tied dates without skipping older entries", async () => {
	await runInDurableObject(ns.get(ns.idFromName(crypto.randomUUID())), async (_, state) => {
		const sql = state.storage.sql;
		const { library } = new ThreadRepository(sql).jobs;
		sql.exec("INSERT INTO threads(id,created_at,last_message_at) VALUES ('topic',1,1)");
		for (let i = 0; i < 31; i++) {
			sql.exec(
				"INSERT INTO research_jobs(id,thread,goal,query,due,remaining,available,status) VALUES(?,'topic',?,'query',1,0,1,'completed')",
				`job${i}`,
				`結果${i}`,
			);
		}
		for (let i = 1; i <= 12; i++) {
			sql.exec("INSERT INTO research_runs VALUES('job0',?,100,'quiet')", i);
			if (i > 1) sql.exec("INSERT INTO research_results VALUES('job0',?,?)", i, `本文${i}`);
		}
		const jobs = [1, 2, 3, 4].flatMap((page) => library.jobs({ page }).jobs);
		expect(jobs).toHaveLength(31);
		expect(new Set(jobs.map((j) => j.ref)).size).toBe(31);
		const run = jobs[0]?.ref;
		if (!run) throw Error();
		expect(library.jobs({ run, page: 1 }).jobs[0]?.events?.at(-1)?.body).toBe("本文3");
		const last = library.jobs({ run, page: 2 });
		expect(last.more).toBe(false);
		expect(last.jobs[0]?.events?.map((e) => e.body)).toEqual(["本文2", null]);
	});
});

it("resolves MCP revisions from the current document without exposing a thread identifier", async () => {
	await runInDurableObject(ns.get(ns.idFromName(crypto.randomUUID())), async (_, state) => {
		const sql = state.storage.sql;
		const repo = new ThreadRepository(sql);
		sql.exec("INSERT INTO threads(id,created_at,last_message_at) VALUES ('topic',1,1)");
		const first = publish(repo, sql, "架空の原稿");
		const update = { key: first.key, version: 1 };
		const request = { ...plan, days: 1, steps: [{ kind: "related" as const }], update };
		const { jobs } = repo;
		expect(() => jobs.register("wrong", "other", request, due)).toThrow();
		expect(() =>
			jobs.register("stale", undefined, { ...request, update: { ...update, version: 2 } }, due),
		).toThrow();
		const revised = jobs.register("revise", undefined, request, due);
		expect(revised.thread).toBe("topic");
		expect(jobs.register("revise", undefined, request, due)).toEqual(revised);
		const job = jobs.claim(revised.id, 1, due);
		if (!job) throw Error();
		expect(jobs.documents.prior(job)?.markdown).toBe("架空の原稿");
	});
});
it("revises a filed document after the source expires and keeps deletion provenance across threads", async () => {
	await runInDurableObject(ns.get(ns.idFromName(crypto.randomUUID())), async (_, state) => {
		const sql = state.storage.sql;
		const repo = new ThreadRepository(sql);
		const { jobs } = repo;
		sql.exec("INSERT INTO threads(id,created_at,last_message_at) VALUES ('topic',1,1)");
		const first = publish(repo, sql, "要旨に含まれる会場名");
		expect(jobs.documents.search("会場名")).toEqual([]);
		expect(
			jobs.spaces.apply(
				{ kind: "file", key: first.key, source: first.source, destination: { title: "展示" } },
				jobs.spaces.stamp(),
				due,
			),
		).toBe(true);
		repo.pruneThreads(due);
		expect(repo.get("topic")).toBeUndefined();
		const [match] = jobs.documents.search("会場名");
		if (!match) throw Error();
		expect(jobs.documents.target("other", first)).toBeUndefined();
		expect(jobs.documents.target("other", { ...match.update, space: "foreign" })).toBeUndefined();
		sql.exec("INSERT INTO threads(id,created_at,last_message_at) VALUES ('other',?,?)", due, due);
		sql.exec("INSERT INTO thread_sources(message_id,thread) VALUES('edit','other')");
		const change = {
			...plan,
			days: 1,
			steps: [{ kind: "related" as const }],
			update: match.update,
		};
		expect(jobs.create("other", "edit", change, due)).toContain("引き受け");
		const { id } = sql.exec<{ id: string }>("SELECT id FROM research_jobs").one();
		const job = jobs.claim(id, 1, due);
		if (!job) throw Error();
		expect(jobs.documents.prior(job)?.markdown).toBe("要旨に含まれる会場名");
		expect(jobs.documents.stage(job)).toEqual({ key: first.key, version: 2 });
		jobs.finish(job, "新版", due);
		expect(new ThreadRepository(sql).jobs.reports.revision(first.key, 2)?.markdown).toBe("新版");
		expect(
			sql.exec("SELECT parent_job FROM document_revisions WHERE revision=2").one().parent_job,
		).toBe(first.source);
		expect(jobs.library.report({ document: first.key, page: 1 }).latest).toBe(2);
		repo.invalidateSource("要旨に含まれる会場名");
		expect(jobs.library.report({ document: first.key, page: 1 }).jobs).toEqual([]);
		expect(jobs.list()).toEqual([]);
	});
});

it.each([false, true])(
	"keeps approved history on retry and cancellation, and stops a watch after a manual edit (expiry %s)",
	async (expire) => {
		await runInDurableObject(ns.get(ns.idFromName(crypto.randomUUID())), async (_, state) => {
			const sql = state.storage.sql;
			const repo = new ThreadRepository(sql);
			const { jobs } = repo;
			sql.exec("INSERT INTO threads(id,created_at,last_message_at) VALUES ('topic',1,1)");
			const first = publish(repo, sql, "first");
			const { key } = first;
			expect(
				jobs.spaces.apply(
					{ kind: "file", key, source: first.source, destination: { title: "展示" } },
					jobs.spaces.stamp(),
					due,
				),
			).toBe(true);
			function start(source: string) {
				const update = jobs.documents.search("", key)[0]?.update;
				if (!update) throw Error();
				sql.exec("INSERT INTO thread_sources(message_id,thread) VALUES (?,'topic')", source);
				expect(jobs.create("topic", source, { ...plan, update }, due - day)).toContain(
					"予約しました",
				);
				return sql.exec<{ id: string }>("SELECT id FROM research_jobs WHERE source=?", source).one()
					.id;
			}
			const id = start("watch");
			const job = jobs.claim(id, 1, due);
			if (!job) throw Error();
			jobs.stage(job, "開幕");
			jobs.watches.stage(job);
			jobs.fail(job, due);
			expect(jobs.documents.latest(key)?.revision).toBe(1);
			const retry = jobs.claim(id, job.version + 1, due + 300000);
			if (!retry?.pending) throw Error();
			jobs.watches.stage(retry);
			jobs.finish(retry, retry.pending, due + 300000);
			expect(jobs.cancel(id, retry.version + 1)).toBe(true);
			expect(jobs.documents.latest(key)?.revision).toBe(2);
			const other = start("other");
			const active = jobs.claim(other, 1, due);
			if (!active) throw Error();
			const update = jobs.documents.search("", key)[0]?.update;
			publish(repo, sql, "manual", update);
			expect(jobs.stage(active, "競合")).toBe(false);
			expect(jobs.list().find((j) => j.id === other)?.status).toBe("cancelled");
			expect(jobs.documents.latest(key)?.revision).toBe(3);
			const original = jobs.library.report({ document: key, version: 2, page: 1 }).jobs[0];
			if (!original?.ref) throw Error();
			if (expire) {
				repo.pruneThreads(due);
				expect(jobs.list()).toHaveLength(0);
			}
			const archived = jobs.library.jobs({ page: 1, run: original.ref }).jobs[0];
			expect(archived).toMatchObject({
				status: "cancelled",
				space: { title: "展示" },
				events: [{ outcome: "reported", published: { key, version: 2 } }, { outcome: "retry" }],
			});
			if (expire) expect(archived?.topic).toBeUndefined();
			const space = archived?.space?.ref;
			if (!space) throw Error();
			const activity = () =>
				jobs.library.spaces({ page: 1, space, section: "overview" }).overview?.events;
			expect(activity()).toContainEqual(
				expect.objectContaining({ run: original.ref, key, version: 2, outcome: "reported" }),
			);
			expect(activity()).toContainEqual(
				expect.objectContaining({ run: original.ref, version: null, outcome: "retry" }),
			);
			expect(jobs.library.report({ document: key, version: 2, page: 1 }).jobs[0]?.ref).toBe(
				original.ref,
			);
			repo.invalidateSource("watch");
			expect(activity()?.some((e) => e.run === original.ref)).toBe(false);
			expect(jobs.library.jobs({ page: 1, run: original.ref }).jobs).toEqual([]);
			expect(jobs.library.jobs({ page: 1 }).jobs).toHaveLength(1);
			expect(jobs.documents.latest(key)?.revision).toBe(1);
		});
	},
);

it("preserves only filed execution records on natural expiry and erases them with the space", async () => {
	await runInDurableObject(ns.get(ns.idFromName(crypto.randomUUID())), async (_, state) => {
		const sql = state.storage.sql;
		const repo = new ThreadRepository(sql);
		const { jobs } = repo;
		sql.exec("INSERT INTO threads(id,created_at,last_message_at) VALUES ('topic',1,1)");
		const first = publish(repo, sql, "filed");
		const unfiled = publish(repo, sql, "unfiled");
		expect(
			jobs.spaces.apply(
				{ kind: "file", key: first.key, source: first.source, destination: { title: "資料" } },
				jobs.spaces.stamp(),
				due,
			),
		).toBe(true);
		const run = jobs.library.report({ page: 1, document: first.key }).jobs[0]?.ref;
		if (!run) throw Error();
		sql.exec("UPDATE research_jobs SET query='sensitive-query' WHERE id=?", first.source);
		repo.pruneThreads(due);
		repo.pruneThreads(due + 1);
		expect(repo.get("topic")).toBeUndefined();
		for (const table of ["thread_sources", "research_jobs", "research_results", "research_runs"]) {
			expect(sql.exec(`SELECT * FROM ${table}`).toArray()).toEqual([]);
		}
		expect(JSON.stringify(sql.exec("SELECT * FROM saved_jobs").toArray())).not.toContain(
			"sensitive-query",
		);
		expect(jobs.library.report({ page: 1, document: unfiled.key }).jobs).toEqual([]);
		const library = new ThreadRepository(sql).jobs.library;
		const spaceRef = library.spaces({ page: 1 }).items[0]?.ref;
		if (!spaceRef) throw Error();
		expect(library.spaces({ space: spaceRef, page: 1, section: "jobs" }).jobs).toMatchObject([
			{ ref: run },
		]);
		expect(library.spaces({ space: spaceRef, page: 1, section: "topics" }).topics).toEqual([]);
		const list = library.jobs({ page: 1 });
		expect(list.jobs).toHaveLength(1);
		expect(list.jobs[0]).toMatchObject({
			ref: run,
			space: { title: "資料" },
			published: { key: first.key, version: 1 },
		});
		expect(list.jobs[0]?.topic).toBeUndefined();
		expect(library.jobs({ page: 1, run }).jobs[0]?.events?.[0]?.body).toBe("filed");
		expect(library.report({ page: 1, document: first.key }).jobs[0]?.ref).toBe(run);
		const space = jobs.spaces.named("資料");
		if (!space) throw Error();
		expect(
			jobs.spaces.apply({ kind: "deleteSpace", key: space.id }, jobs.spaces.stamp(), due),
		).toBe(true);
		expect(library.jobs({ page: 1, run }).jobs).toEqual([]);
		expect(sql.exec("SELECT * FROM saved_runs").toArray()).toEqual([]);
	});
});

it.each(["revision", "restore", "watch"])(
	"publishes one immutable edition after a %s delivery is interrupted and resumed",
	async (mode) => {
		await runInDurableObject(ns.get(ns.idFromName(crypto.randomUUID())), async (_, state) => {
			const sql = state.storage.sql;
			const repo = new ThreadRepository(sql);
			const { jobs } = repo;
			sql.exec("INSERT INTO threads(id,created_at,last_message_at) VALUES ('topic',1,1)");
			const first = publish(repo, sql, "first");
			const second = publish(repo, sql, "second", first);
			const { key } = first;
			expect(
				jobs.spaces.apply(
					{ kind: "file", key, source: second.source, destination: { title: "旅行" } },
					jobs.spaces.stamp(),
					due,
				),
			).toBe(true);
			const update = jobs.documents.search("", key)[0]?.update;
			if (!update?.space) throw Error("No saved document");
			const filed = update.space;
			const request = {
				source: "approval",
				plan: {
					...plan,
					days: 1,
					update,
					...(mode === "watch" ? {} : { steps: [{ kind: "related" as const }] }),
					...(mode === "restore" ? { restore: { version: 1, source: first.source } } : {}),
				},
			};
			sql.exec("INSERT INTO thread_sources(message_id,thread) VALUES('approval','topic')");
			state.storage.transactionSync(() =>
				resolveResearchChoice(
					jobs,
					{ kind: "research", approve: true, request, filed },
					"topic",
					due - 1,
				),
			);
			const { id } = sql
				.exec<{ id: string }>("SELECT id FROM research_jobs WHERE source='approval'")
				.one();
			const job = jobs.claim(id, 1, due);
			if (!job) throw Error("Not scheduled");
			const publication = mode === "watch" ? jobs.watches : jobs.documents;
			const result = mode === "restore" ? "first" : "new";
			expect(jobs.stage(job, result)).toBe(true);
			expect(publication.stage(job)).toEqual({ key, version: 3 });
			expect(jobs.library.report({ document: key, page: 1 }).latest).toBe(2);
			// The lease expires after staging but before the delivery can be recorded.
			const retry = jobs.claim(id, job.version, due + 300001);
			if (!retry?.pending) throw Error("Missing pending delivery");
			expect(publication.stage(retry)).toEqual({ key, version: 3 });
			jobs.finish(retry, retry.pending, due + 300001);
			jobs.finish(job, result, due + 300002);
			const page = jobs.library.report({ document: key, page: 1 });
			expect(page.latest).toBe(3);
			expect(page.previous).toBe("second");
			expect(page.jobs[0]?.document?.markdown).toContain(result);
			expect(jobs.reports.revision(key, 1)?.markdown).toBe("first");
			expect(jobs.history(id).map((event) => event.outcome)).toEqual(["reported", "retry"]);
		});
	},
);

it("targets a unique saved title in the same thread and revokes its quoted prompt on deletion", async () => {
	await runInDurableObject(ns.get(ns.idFromName(crypto.randomUUID())), async (_, state) => {
		const sql = state.storage.sql;
		const { jobs } = new ThreadRepository(sql);
		sql.exec("INSERT INTO threads(id,created_at,last_message_at) VALUES ('topic',1,1)");
		const doc = publish(new ThreadRepository(sql), sql, "first");
		jobs.spaces.apply(
			{ kind: "file", key: doc.key, source: doc.source, destination: { title: "資料" } },
			jobs.spaces.stamp(),
			due,
		);
		const refs = jobs.documents.revisionTargets("topic", plan.goal);
		expect(refs).toHaveLength(1);
		expect(jobs.documents.revisionTargets("topic", "架空")).toEqual([]);
		expect(jobs.documents.revisionTargets("other", plan.goal)).toEqual([]);
		const ref = refs[0];
		if (!ref) throw Error();
		sql.exec(
			"INSERT INTO family_messages(id,event_id,day,at,role) VALUES('push:1','push:1','2030-01-01',1,'assistant')",
		);
		sql.exec(
			"INSERT INTO thread_members(message_id,thread,line_id) VALUES('push:1','topic','line')",
		);
		sql.exec("INSERT INTO thread_sources(message_id,thread) VALUES('push:1','topic')");
		jobs.documents.linkPrompt("push:1", ref);
		expect(jobs.documents.quoted("line")).toBe(doc.key);
		jobs.spaces.apply({ kind: "deleteDocument", key: doc.key }, jobs.spaces.stamp(), due);
		expect(jobs.documents.quoted("line")).toBeUndefined();
	});
});
it("reviews confirmed outcomes once and forgets them with their job", async () => {
	await runInDurableObject(ns.get(ns.idFromName(crypto.randomUUID())), async (instance, state) => {
		const sql = state.storage.sql;
		const repo = new ThreadRepository(sql);
		const now = Date.now();
		sql.exec("INSERT INTO threads(id,created_at,last_message_at) VALUES ('topic',1,1)");
		const verified = {
			...plan,
			days: 1,
			steps: [{ kind: "lists" as const }],
			verify: { condition: "項目を確認", options: [] },
		};
		for (const source of [
			"reported",
			"incomplete",
			"insufficient",
			"malformed",
			"disallowed",
			"exhausted",
		] as const) {
			sql.exec("INSERT INTO thread_sources(message_id,thread) VALUES (?,'topic')", source);
			repo.jobs.create("topic", source, verified, now);
			const { id } = sql
				.exec<{ id: string }>("SELECT id FROM research_jobs WHERE source=?", source)
				.one();
			const job = repo.jobs.claim(id, 1, now);
			if (!job) throw Error();
			if (source === "reported") {
				repo.jobs.documents.stage(job);
				repo.jobs.finish(job, "完了", now);
			} else {
				expect(repo.jobs.stageNotice(job, source, "不足")).toBe(true);
				repo.jobs.finishNotice(job, source, "不足", now);
				repo.jobs.finishNotice(job, source, "不足", now);
			}
		}
		expect((await instance.briefingStats()).secretary).toMatchObject({
			completed: 1,
			verified: 1,
			incomplete: 5,
			insufficient: 1,
			malformed: 1,
			disallowed: 1,
			exhausted: 1,
			failed: 0,
		});
		sql.exec("DELETE FROM thread_sources WHERE message_id='insufficient'");
		expect((await instance.briefingStats()).secretary).toMatchObject({
			incomplete: 4,
			insufficient: 0,
			failed: 0,
		});
		sql.exec("DELETE FROM thread_sources WHERE message_id!='reported'");
		expect((await instance.briefingStats()).secretary?.incomplete).toBe(0);
	});
});

it.each([true, false])(
	"counts only confirmed verification notices after delivery retries (delivered=%s)",
	async (delivered) => {
		await runInDurableObject(
			ns.get(ns.idFromName(crypto.randomUUID())),
			async (instance, state) => {
				const sql = state.storage.sql;
				const { jobs } = new ThreadRepository(sql);
				const now = Date.now();
				sql.exec("INSERT INTO threads(id,created_at,last_message_at) VALUES ('topic',1,1)");
				sql.exec("INSERT INTO thread_sources(message_id,thread) VALUES ('source','topic')");
				jobs.create(
					"topic",
					"source",
					{
						...plan,
						days: 1,
						steps: [{ kind: "lists" }],
						verify: { condition: "項目を確認", options: [] },
					},
					now - 600000,
				);
				const row = jobs.list()[0];
				if (!row) throw Error();
				let version = row.version;
				for (let i = 0; i < 3; i++) {
					const at = now - (2 - i) * 300000;
					const job = jobs.claim(row.id, version, at);
					if (!job) throw Error();
					if (i > 0) expect(job.pending).toBe("根拠不足");
					expect(jobs.stageNotice(job, "insufficient", "根拠不足")).toBe(true);
					expect(jobs.library.jobs({ page: 1 }).jobs[0]?.progress).not.toHaveProperty("incomplete");
					if (i === 2 && delivered) jobs.finishNotice(job, "insufficient", "根拠不足", now);
					else jobs.fail(job, at);
					version = job.version + 1;
				}
				expect((await instance.briefingStats()).secretary).toMatchObject({
					failed: delivered ? 0 : 1,
					incomplete: delivered ? 1 : 0,
					insufficient: delivered ? 1 : 0,
				});
				const item = jobs.library.jobs({ page: 1 }).jobs[0];
				expect(item?.status).toBe("failed");
				expect(!!item?.progress?.incomplete).toBe(delivered);
				if (delivered) expect(item?.progress?.stopReason).toContain("根拠");
			},
		);
	},
);
