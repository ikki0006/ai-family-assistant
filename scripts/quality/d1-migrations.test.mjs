import assert from "node:assert/strict";
import test from "node:test";
import { migrate } from "../d1-migrations.mjs";

const files = ["0001_base.sql", "0002_event.sql"];
const env = {
	GITHUB_REF: "refs/heads/main",
	GITHUB_SHA: "abc",
	CLOUDFLARE_ACCOUNT_ID: "test",
	CLOUDFLARE_API_TOKEN: "test",
	OPERATION: "apply",
	CONFIRMATION: "APPLY abc 0002_event.sql",
};
function fixture(initial = [files[0]]) {
	let applied = initial;
	const calls = [];
	const output = [];
	function wrangler(...args) {
		calls.push(args);
		if (args[0] === "migrations") applied = files;
		return JSON.stringify([{ success: true, results: applied.map((name) => ({ name })) }]);
	}
	return {
		calls,
		output,
		run: (overrides) => migrate({ ...env, ...overrides }, files, wrangler, (s) => output.push(s)),
	};
}
test("list only reads the ledger and reports the exact confirmation", () => {
	const db = fixture();
	db.run({ OPERATION: "list" });
	assert.deepEqual(db.calls, [
		[
			"execute",
			"DB",
			"--remote",
			"--json",
			"--command",
			"SELECT name FROM d1_migrations ORDER BY id",
		],
	]);
	assert.ok(db.output[1].includes(env.CONFIRMATION));
});
test("apply checks the pending set again after the migration and is a no-op on rerun", () => {
	const db = fixture();
	db.run();
	db.run();
	assert.deepEqual(
		db.calls.map((args) => args[0]),
		["execute", "migrations", "execute", "execute"],
	);
	assert.deepEqual(db.calls[1], ["migrations", "apply", "DB", "--remote"]);
});
test("stale plan, unexpected history, missing approval or credentials and non-main refs never apply", () => {
	for (const [db, overrides] of [
		[fixture([]), {}],
		[fixture(["unknown.sql"]), {}],
		[fixture(), { GITHUB_SHA: "new" }],
		[fixture(), { CONFIRMATION: "" }],
		[fixture(), { CLOUDFLARE_API_TOKEN: "" }],
		[fixture(), { GITHUB_REF: "refs/heads/other" }],
		[fixture(), { OPERATION: "invalid" }],
	]) {
		assert.throws(() => db.run(overrides));
		assert.ok(db.calls.every(([command]) => command === "execute"));
	}
});
