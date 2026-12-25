import type {
	Destination,
	DocumentHead,
	Space,
	SpaceCatalog,
	SpaceChange,
} from "../../application/ports/spaces";

const spaceRows = `SELECT s.id,s.title,(SELECT count(*) FROM documents WHERE space=s.id) AS count,
 (SELECT count(*) FROM space_plans WHERE space=s.id) AS pending FROM spaces s`;
const documentRows = `SELECT r.locator AS key,r.revision AS version,r.source_job AS source,
 (SELECT goal FROM document_revisions WHERE locator=r.locator ORDER BY revision LIMIT 1) AS title,s.title AS space,(SELECT count(*) FROM document_revisions WHERE locator=r.locator) AS count
 FROM document_revisions r JOIN documents d ON d.locator=r.locator LEFT JOIN spaces s ON s.id=d.space
 WHERE r.revision=(SELECT max(revision) FROM document_revisions WHERE locator=r.locator)
 AND NOT EXISTS(SELECT 1 FROM verified_reports v WHERE v.locator=r.locator AND v.verified IS NULL)`;

export class SpaceStore implements SpaceCatalog {
	constructor(private sql: SqlStorage) {
		sql.exec("CREATE UNIQUE INDEX IF NOT EXISTS space_title ON spaces(title COLLATE NOCASE)");
		sql.exec("CREATE INDEX IF NOT EXISTS space_docs ON documents(space)");
		sql.exec(
			"CREATE TABLE IF NOT EXISTS space_plans(job TEXT PRIMARY KEY REFERENCES research_jobs(id) ON DELETE CASCADE,space TEXT NOT NULL REFERENCES spaces(id))",
		);
		// Keep only opaque references after the underlying thread expires.
		sql.exec(
			"CREATE TABLE IF NOT EXISTS revision_sources(job TEXT PRIMARY KEY REFERENCES document_revisions(source_job) ON DELETE CASCADE,thread TEXT NOT NULL,message TEXT)",
		);
		sql.exec("CREATE INDEX IF NOT EXISTS revision_message ON revision_sources(message)");
		sql.exec("CREATE INDEX IF NOT EXISTS revision_thread ON revision_sources(thread)");
		sql.exec(`CREATE TRIGGER IF NOT EXISTS file_on_publish AFTER INSERT ON document_revisions BEGIN
 UPDATE documents SET space=(SELECT space FROM space_plans WHERE job=NEW.source_job)
 WHERE locator=NEW.locator AND EXISTS(SELECT 1 FROM space_plans WHERE job=NEW.source_job);
 INSERT OR IGNORE INTO revision_sources SELECT id,thread,source FROM research_jobs
 WHERE id=NEW.source_job AND EXISTS(SELECT 1 FROM documents WHERE locator=NEW.locator AND space IS NOT NULL);
 DELETE FROM space_plans WHERE job=NEW.source_job;
 END`);
		sql.exec(`CREATE TRIGGER IF NOT EXISTS release_filing AFTER UPDATE OF status ON research_jobs
 WHEN NEW.status IN ('failed','cancelled') BEGIN DELETE FROM space_plans WHERE job=NEW.id; END`);
		sql.exec(
			"CREATE TABLE IF NOT EXISTS space_clock (id INTEGER PRIMARY KEY, version INTEGER NOT NULL)",
		);
		sql.exec("INSERT OR IGNORE INTO space_clock VALUES(1,1)");
		for (const table of ["spaces", "document_revisions", "space_plans"]) {
			for (const op of ["INSERT", "DELETE"]) {
				sql.exec(`CREATE TRIGGER IF NOT EXISTS clock_${table}_${op} AFTER ${op} ON ${table}
 BEGIN UPDATE space_clock SET version=version+1; END`);
			}
		}
		sql.exec(`CREATE TRIGGER IF NOT EXISTS clock_update_request AFTER INSERT ON research_jobs
 WHEN json_extract(NEW.workflow,'$.update.key') IS NOT NULL BEGIN UPDATE space_clock SET version=version+1; END`);
		sql.exec(`CREATE TRIGGER IF NOT EXISTS clock_filing AFTER UPDATE OF space ON documents
 BEGIN UPDATE space_clock SET version=version+1; END`);
	}
	restore(key: string, version: number) {
		const doc = this.document(key);
		if (!doc?.space || version >= doc.version) return;
		const row = this.sql
			.exec<{ space: string; source: string; identical: number }>(
				`SELECT d.space,r.source_job AS source,r.markdown=h.markdown AS identical FROM documents d
 JOIN document_revisions r ON r.locator=d.locator JOIN document_revisions h ON h.source_job=?
 WHERE d.locator=? AND r.revision=? AND d.space IS NOT NULL`,
				doc.source,
				doc.key,
				version,
			)
			.toArray()[0];
		if (!row) return;
		return {
			source: row.source,
			identical: !!row.identical,
			target: {
				title: doc.title,
				space: doc.space,
				update: { key: doc.key, version: doc.version, parent: doc.source, space: row.space },
			},
		};
	}
	stamp() {
		return this.sql.exec<{ version: number }>("SELECT version FROM space_clock WHERE id=1").one()
			.version;
	}
	list(offset: number) {
		return this.sql
			.exec<Space>(`${spaceRows} ORDER BY s.created_at DESC,s.id LIMIT 6 OFFSET ?`, offset)
			.toArray();
	}
	named(title: string) {
		return this.sql.exec<Space>(`${spaceRows} WHERE s.title=? COLLATE NOCASE`, title).toArray()[0];
	}
	find(prefix: string) {
		const rows = this.sql
			.exec<Space>(`${spaceRows} WHERE s.id LIKE ? LIMIT 2`, `${prefix}%`)
			.toArray();
		return rows.length === 1 ? rows[0] : undefined;
	}
	documents(offset: number, space?: string) {
		return this.sql
			.exec<DocumentHead>(
				`${documentRows} AND (? IS NULL OR d.space=?) ORDER BY r.created_at DESC,r.locator LIMIT 6 OFFSET ?`,
				space ?? null,
				space ?? null,
				offset,
			)
			.toArray();
	}
	document(prefix: string) {
		const rows = this.sql
			.exec<DocumentHead>(`${documentRows} AND r.locator LIKE ? LIMIT 2`, `${prefix}%`)
			.toArray();
		return rows.length === 1 ? rows[0] : undefined;
	}
	existing(key: string) {
		return this.sql
			.exec<{ id: string; title: string }>(
				"SELECT s.id,s.title FROM spaces s JOIN documents d ON d.space=s.id WHERE d.locator=?",
				key,
			)
			.toArray()[0];
	}
	valid(target: Destination) {
		return this.named(target.title)?.id === target.id;
	}
	private ensure(target: Destination, now: number) {
		if (target.id) return target.id;
		const id = crypto.randomUUID();
		this.sql.exec("INSERT INTO spaces VALUES(?,?,?)", id, target.title, now);
		return id;
	}
	reserve(job: string, target: Destination, now: number) {
		this.sql.exec("INSERT INTO space_plans VALUES(?,?)", job, this.ensure(target, now));
	}
	deliveries(change: SpaceChange) {
		if (change.kind !== "deleteDocument" && change.kind !== "deleteSpace") return [];
		return this.sql
			.exec<{ id: string }>(
				`SELECT 'research:'||j.id||':'||j.due AS id FROM research_jobs j
 JOIN job_documents jd ON jd.job=j.id JOIN documents d ON d.locator=jd.locator
 WHERE d.${change.kind === "deleteDocument" ? "locator" : "space"}=?
 UNION SELECT p.delivery FROM watch_publications p JOIN document_watches w ON w.job=p.job WHERE w.${change.kind === "deleteDocument" ? "locator" : "space"}=?`,
				change.key,
				change.key,
			)
			.toArray();
	}
	apply(change: SpaceChange, stamp: number, now: number) {
		if (this.stamp() !== stamp) return false;
		if ("destination" in change && !this.valid(change.destination)) return false;
		switch (change.kind) {
			case "create":
				this.ensure(change.destination, now);
				break;
			case "file":
				return this.file(change, now);
			case "deleteDocument":
				if (!this.document(change.key)) return false;
				this.eraseDocument(change.key);
				break;
			case "deleteSpace":
				this.sql.exec(
					"DELETE FROM research_jobs WHERE id IN (SELECT job FROM space_plans WHERE space=?)",
					change.key,
				);
				for (const { locator } of this.sql
					.exec<{ locator: string }>("SELECT locator FROM documents WHERE space=?", change.key)
					.toArray())
					this.eraseDocument(locator);
				this.sql.exec("DELETE FROM spaces WHERE id=?", change.key);
				break;
		}
		return true;
	}
	private file(change: Extract<SpaceChange, { kind: "file" }>, now: number) {
		const { key, source, destination } = change;
		const doc = this.document(key);
		if (!doc || doc.space || doc.source !== source) return false;
		// All versions must be migrated and verified. A draft must not become permanent by accident.
		if (
			this.sql
				.exec(
					`SELECT 1 FROM job_documents d LEFT JOIN verified_reports c ON c.source_job=d.job
 WHERE d.locator=? AND c.verified IS NULL LIMIT 1`,
					key,
				)
				.toArray().length
		)
			return false;
		if (
			this.sql
				.exec(
					`SELECT 1 FROM research_jobs WHERE json_extract(workflow,'$.update.key')=? AND status NOT IN ('completed','cancelled','failed') LIMIT 1`,
					key,
				)
				.toArray().length
		)
			return false;
		this.sql.exec(
			"UPDATE documents SET space=? WHERE locator=?",
			this.ensure(destination, now),
			key,
		);
		this.sql.exec(
			`INSERT INTO revision_sources SELECT j.id,j.thread,j.source FROM research_jobs j
 JOIN document_revisions r ON j.id=r.source_job WHERE r.locator=?`,
			key,
		);
		return true;
	}
	private eraseDocument(key: string, from = 1) {
		this.sql.exec(
			"DELETE FROM research_jobs WHERE id IN (SELECT job FROM document_watches WHERE locator=? AND revision>=?)",
			key,
			from,
		);
		this.sql.exec(
			`DELETE FROM research_jobs WHERE id IN (SELECT job FROM job_documents WHERE locator=? AND revision>=?)
 OR (json_extract(workflow,'$.update.key')=? AND json_extract(workflow,'$.update.version')>=?)`,
			key,
			from,
			key,
			from - 1,
		);
		this.sql.exec("DELETE FROM document_revisions WHERE locator=? AND revision>=?", key, from);
		this.sql.exec(
			"DELETE FROM documents WHERE locator=? AND NOT EXISTS(SELECT 1 FROM document_revisions WHERE locator=?)",
			key,
			key,
		);
	}
	forget(scope: "message" | "thread", value: string) {
		this.sql.exec(`DELETE FROM saved_jobs WHERE ${scope}=?`, value);
		const rows = this.sql
			.exec<{ locator: string; first: number }>(
				`SELECT r.locator,min(r.revision) AS first FROM revision_sources s
 JOIN document_revisions r ON r.source_job=s.job WHERE s.${scope}=? GROUP BY r.locator`,
				value,
			)
			.toArray();
		for (const row of rows) this.eraseDocument(row.locator, row.first);
	}
	reset() {
		this.sql.exec("DELETE FROM space_plans");
		this.sql.exec("DELETE FROM documents");
		this.sql.exec("DELETE FROM spaces");
	}
}
