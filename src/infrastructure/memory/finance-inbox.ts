// One expiring preview per sender. A second request invalidates all older buttons.
export class FinanceInbox {
	constructor(private sql: SqlStorage) {
		sql.exec(
			"CREATE TABLE IF NOT EXISTS finance_inbox(owner TEXT PRIMARY KEY,ticket TEXT UNIQUE,source TEXT,request TEXT,expires INTEGER,payload TEXT)",
		);
		sql.exec("CREATE TABLE IF NOT EXISTS finance_seen(id TEXT PRIMARY KEY,expires INTEGER)");
	}
	prune(now: number) {
		this.sql.exec("DELETE FROM finance_inbox WHERE expires<=?", now);
		this.sql.exec("DELETE FROM finance_seen WHERE expires<=?", now);
	}
	recordFailure(id: string) {
		if (!this.seen(`deleted:${id}`)) this.claim(`failed:${id}`);
	}
	failures(now: number) {
		return this.sql
			.exec<{ n: number }>(
				"SELECT count(*) n FROM finance_seen WHERE id GLOB 'failed:*' AND expires>?",
				now,
			)
			.one().n;
	}
	reset() {
		this.sql.exec("DELETE FROM finance_seen WHERE id GLOB 'failed:*'");
		this.sql.exec("DELETE FROM finance_inbox");
	}
	forget(id: string) {
		this.sql.exec("DELETE FROM finance_seen WHERE id=?", `failed:${id}`);
		this.sql.exec("DELETE FROM finance_inbox WHERE source=? OR request=?", id, id);
		this.claim(id);
		this.claim(`deleted:${id}`);
	}
	seen(id: string) {
		return !!this.sql.exec("SELECT 1 FROM finance_seen WHERE id=?", id).toArray().length;
	}
	claim(id: string) {
		return (
			this.sql.exec("INSERT OR IGNORE INTO finance_seen VALUES(?,?)", id, Date.now() + 86400000)
				.rowsWritten === 1
		);
	}
	put(owner: string, source: string, request: string, payload: string, expires: number) {
		const ticket = crypto.randomUUID();
		this.sql.exec(
			"INSERT OR REPLACE INTO finance_inbox VALUES(?,?,?,?,?,?)",
			owner,
			ticket,
			source,
			request,
			expires,
			payload,
		);
		return ticket;
	}
	find(by: "owner" | "ticket", value: string) {
		return this.sql
			.exec<{
				ticket: string;
				owner: string;
				source: string;
				request: string;
				payload: string;
				expires: number;
			}>(`SELECT * FROM finance_inbox WHERE ${by}=? AND expires>?`, value, Date.now())
			.toArray()[0];
	}
	remove(ticket: string) {
		this.sql.exec("DELETE FROM finance_inbox WHERE ticket=?", ticket);
	}
}
