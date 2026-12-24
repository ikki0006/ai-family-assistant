import assert from "node:assert/strict";
import test from "node:test";
import { planSummary } from "../terraform-summary.mjs";

function resource(address, actions, change = {}) {
	return { address, change: { actions, ...change } };
}

test("shows the Access diff without listing create defaults or leaking callback values", () => {
	const oauth = (uri) => ({
		oauth_configuration: {
			enabled: true,
			dynamic_client_registration: { allowed_uris: [uri], allow_any_on_localhost: false },
		},
	});
	const summary = planSummary(
		{
			resource_changes: [
				resource("cloudflare_zero_trust_access_application.balances[0]", ["update"], {
					before: oauth("https://example.test/old"),
					after: oauth("https://example.test/new"),
				}),
				resource("cloudflare_zero_trust_access_application.web[0]", ["create"], {
					after: {
						name: "private",
						app_launcher_logo_url: null,
						policies: [{ email: "private@example.test" }],
					},
				}),
			],
			output_changes: { web_access_aud: { actions: ["create"], after: "private" } },
		},
		"plan",
	);
	assert.match(summary, /Plan: 1 to add, 1 to change, 0 to destroy\./);
	assert.match(summary, /\+ cloudflare_zero_trust_access_application.web\[0\]/);
	assert.match(
		summary,
		/oauth_configuration.dynamic_client_registration.allowed_uris \(1 → 1 件・内容変更\)/,
	);
	assert.match(summary, /\+ web_access_aud/);
	assert.doesNotMatch(summary, /private|example.test|logo_url|localhost|enabled/);
});

test("counts both orders of replacement once per side and separates data reads", () => {
	const summary = planSummary(
		{
			resource_changes: [
				resource("worker.old", ["delete"]),
				resource("queue.a", ["create", "delete"]),
				resource("queue.b", ["delete", "create"]),
				resource("data.provider.lookup", ["read"]),
				resource("worker.unchanged", ["no-op"]),
				resource('worker.config["secret@example.test"]', ["update"], {
					before: { labels: { "secret@example.test": "private" }, url: null },
					after: { labels: {}, url: null },
					after_unknown: { url: true },
				}),
			],
		},
		"apply",
	);
	assert.match(summary, /Plan: 2 to add, 1 to change, 3 to destroy/);
	assert.match(summary, /\+\/- queue.a/);
	assert.match(summary, /-\/\+ queue.b/);
	assert.match(summary, /url \(known after apply\)/);
	assert.doesNotMatch(summary, /unchanged|secret|private/);
});
test("distinguishes output-only changes from no changes", () => {
	const summary = planSummary(
		{ output_changes: { worker_name: { actions: ["create"] }, unused: { actions: ["no-op"] } } },
		"plan",
	);
	assert.match(summary, /0 to add, 0 to change, 0 to destroy/);
	assert.match(summary, /リソース変更なし/);
	assert.match(summary, /\+ worker_name/);
	assert.doesNotMatch(summary, /unused/);
	assert.doesNotMatch(planSummary({}, "plan"), /Changes to Outputs/);
});
