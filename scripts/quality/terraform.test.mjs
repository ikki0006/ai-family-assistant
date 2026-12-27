import assert from "node:assert/strict";
import test from "node:test";
import { execute } from "../terraform.mjs";

const worker = "cloudflare_worker.bot";
const state = [worker, "cloudflare_d1_database.family"];
const access = "cloudflare_zero_trust_access_application.balances[0]";
function fixture(resources = state, applyable = true) {
	const calls = [];
	const reports = [];
	const env = {
		OPERATION: "plan",
		GITHUB_REF: "refs/heads/main",
		CLOUDFLARE_ACCOUNT_ID: "example",
		TF_DATA_DIR: "/tmp/test",
	};
	function terraform(...args) {
		calls.push(args);
		if (args[0] === "state") return resources.join("\n");
		if (args[0] === "show")
			return JSON.stringify({
				applyable,
				resource_changes: applyable
					? [
							{
								address: worker,
								change: {
									actions: ["update"],
									before: { name: "private-old" },
									after: { name: "private-new" },
								},
							},
						]
					: [],
			});
	}
	return {
		calls,
		reports,
		run: (options) => execute({ ...env, ...options }, terraform, (line) => reports.push(line)),
	};
}

test("plan reads the production state and reports changes without private values or applying", () => {
	const f = fixture();
	f.run();
	assert.deepEqual(
		f.calls.map(([op]) => op),
		["init", "validate", "state", "plan", "show"],
	);
	assert.match(f.calls[0].at(-1), /example\.r2\.cloudflarestorage\.com/);
	assert.match(f.reports[0], /cloudflare_worker.bot.*update.*name/);
	assert.doesNotMatch(f.reports[0], /private/);
});
test("apply only uses the fresh plan from this run and skips an empty diff", () => {
	const f = fixture();
	f.run({ OPERATION: "apply" });
	const planPath = f.calls[3].at(-1).slice("-out=".length);
	assert.deepEqual(f.calls.at(-1), ["apply", "-lock-timeout=2m", planPath]);
	const empty = fixture(state, false);
	empty.run({ OPERATION: "apply" });
	assert.equal(empty.calls.at(-1)[0], "show");
});
test("refuses other refs, invalid operations, empty state or missing Access inputs", () => {
	for (const [f, options] of [
		[fixture(), { GITHUB_REF: "refs/heads/test" }],
		[fixture(), { OPERATION: "destroy" }],
		[fixture([]), {}],
		[fixture([...state, access]), {}],
		[fixture([...state, "cloudflare_zero_trust_access_application.web[0]"]), {}],
	]) {
		assert.throws(() => f.run({ OPERATION: "apply", ...options }));
		assert.ok(f.calls.every(([op]) => op !== "plan" && op !== "apply"));
	}
});
test("keeps the asset MCP application if its secret is missing", () => {
	const f = fixture([...state, "cloudflare_zero_trust_access_application.asset_mcp[0]"]);
	assert.throws(() => f.run(), /TF_ASSET_MCP_ACCESS/);
	assert.ok(f.calls.every(([op]) => op !== "plan"));
});
