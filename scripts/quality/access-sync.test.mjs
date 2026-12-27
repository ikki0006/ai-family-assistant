import assert from "node:assert/strict";
import test from "node:test";
import { accessInputs, syncAccess } from "../access-sync.mjs";
import { execute } from "../terraform.mjs";

const google_idp_id = "00000000-0000-0000-0000-000000000000";
const common = { team: "family", google_idp_id };
const mcp = { email: "owner@example.test", redirect_uri: "https://chatgpt.com/example" };
const web = { emails: [mcp.email, "other@example.test"] };
const env = {
	OPERATION: "apply",
	GITHUB_REF: "refs/heads/main",
	CLOUDFLARE_ACCOUNT_ID: "example",
	ACCESS_COMMON: JSON.stringify(common),
	MCP_ACCESS: JSON.stringify(mcp),
	WEB_ACCESS: JSON.stringify(web),
};
const outputs = {
	worker_name: { value: "example-worker" },
	balance_access_aud: { value: "private-mcp" },
	web_access_aud: { value: "private-web" },
};
const inputs = accessInputs(env);
const unexpected = () => assert.fail("unexpected call");

test("shares the IdP while preserving Terraform variables and legacy MCP inputs", async () => {
	assert.deepEqual(JSON.parse(inputs.balance), { ...mcp, google_idp_id });
	assert.deepEqual(JSON.parse(inputs.web), { ...web, google_idp_id });
	const legacy = { BALANCE_ACCESS: inputs.balance, WEB_ACCESS: inputs.web };
	await syncAccess(env, accessInputs(legacy), unexpected, () => {}, unexpected);
	assert.deepEqual(accessInputs({ ...legacy, ACCESS_COMMON: env.ACCESS_COMMON }), inputs);
	assert.deepEqual(accessInputs({ ...env, BALANCE_ACCESS: "obsolete" }), inputs);
	for (const bad of [
		{ WEB_ACCESS: "null" },
		{ WEB_ACCESS: '{"emails":["a@x.test,b@y.test"]}' },
		{ MCP_ACCESS: "private" },
		{ ACCESS_COMMON: "" },
		{ ACCESS_COMMON: JSON.stringify({ ...common, team: "https://bad" }) },
		{ WEB_ACCESS: JSON.stringify({ ...web, google_idp_id: "different" }) },
	]) {
		assert.throws(
			() => accessInputs({ ...env, ...bad }),
			(e) => !e.message.includes("private"),
		);
	}
});

test("plan never writes, empty apply repairs only the six Access secrets in one patch", async () => {
	const reports = [];
	const report = (line) => reports.push(line);
	await syncAccess({ ...env, OPERATION: "plan" }, inputs, unexpected, report, unexpected);
	const calls = [];
	const terraform = (op) => {
		calls.push(op);
		if (op === "state") return "cloudflare_worker.bot\ncloudflare_d1_database.family";
		if (op === "show") return '{"applyable":false}';
		if (op === "output") return JSON.stringify(outputs);
	};
	execute(env, terraform, report);
	let sent;
	await syncAccess(env, inputs, terraform, report, async (url, options) => {
		assert.match(url, /\/accounts\/example\/workers\/scripts\/example-worker\/secrets-bulk$/);
		assert.equal(options.method, "PATCH");
		assert.equal(options.headers["Content-Type"], "application/merge-patch+json");
		sent = JSON.parse(options.body).secrets;
		return Response.json({ success: true });
	});
	assert.deepEqual(calls, ["init", "validate", "state", "plan", "show", "output"]);
	assert.deepEqual(Object.fromEntries(Object.entries(sent).map(([k, v]) => [k, v.text])), {
		MCP_ACCESS_TEAM: "family",
		MCP_ACCESS_EMAIL: mcp.email,
		MCP_ACCESS_AUD: "private-mcp",
		WEB_ACCESS_TEAM: "family",
		WEB_ACCESS_EMAILS: web.emails.join(","),
		WEB_ACCESS_AUD: "private-web",
	});
	assert.doesNotMatch(reports.join(" "), /private|example.test/);
});
test("refuses invalid output and redacts failures while keeping Web-only updates isolated", async () => {
	for (const value of ["", "private-mcp"]) {
		await assert.rejects(
			syncAccess(
				env,
				inputs,
				() => JSON.stringify({ ...outputs, web_access_aud: { value } }),
				() => {},
				unexpected,
			),
			/AUD|不足/,
		);
	}
	let keys;
	await assert.rejects(
		syncAccess(
			env,
			{ ...inputs, balance: undefined },
			() => JSON.stringify(outputs),
			() => {},
			async (_, options) => {
				keys = Object.keys(JSON.parse(options.body).secrets);
				throw new Error("private");
			},
		),
		/同期に失敗/,
	);
	assert.deepEqual(keys.sort(), ["WEB_ACCESS_AUD", "WEB_ACCESS_EMAILS", "WEB_ACCESS_TEAM"]);
});
test("uses a separate optional asset MCP application and never shares an audience", async () => {
	const config = accessInputs({ ...env, ASSET_MCP_ACCESS: JSON.stringify(mcp) });
	const resource = "https://example.test/asset-mcp";
	const tf = (aud) => () =>
		JSON.stringify({
			...outputs,
			asset_access_aud: { value: aud },
			asset_mcp_resource: { value: resource },
		});
	let sent;
	await syncAccess(
		env,
		config,
		tf("asset"),
		() => {},
		async (_, options) => {
			sent = JSON.parse(options.body).secrets;
			return Response.json({ success: true });
		},
	);
	assert.equal(sent.ASSET_MCP_ACCESS_AUD.text, "asset");
	assert.equal(sent.ASSET_MCP_RESOURCE.text, resource);
	assert.equal(sent.ASSET_MCP_ACCESS_EMAIL.text, mcp.email);
	assert.equal(sent.ASSET_MCP_ALLOW_WRITE, undefined);
	await assert.rejects(
		syncAccess(env, config, tf("private-mcp"), () => {}, unexpected),
		/AUD/,
	);
});
