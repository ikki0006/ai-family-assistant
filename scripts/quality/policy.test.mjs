import assert from "node:assert/strict";
import test from "node:test";
import ts from "typescript";
import { checkPolicy } from "./policy.mjs";

test("keeps transport in adapters and rejects suppressions", () => {
	for (const statement of ["fetch(url)", 'globalThis["fetch"](url)', "new WebSocket(url)"]) {
		for (const layer of ["application", "domain", "core"])
			assert.throws(() => checkPolicy(`src/${layer}/a.ts`, statement), /network/);
		checkPolicy("src/infrastructure/request.ts", statement);
	}
	checkPolicy("src/application/a.ts", "port.fetch(url)");
	for (const tag of ["@ts-ignore", "@ts-nocheck", "biome-ignore lint", "@ts-expect-error"])
		assert.throws(() => checkPolicy("src/bootstrap/a.ts", `// ${tag}`), /Suppression/);
});
test("protects named tests, table rows and assertions", () => {
	const path = "tests/unit/a.test.ts";
	const before = 'it.each([1,2])("example", n => expect(n).toBeTruthy())';
	for (const after of [
		"",
		before.replace(",2", ""),
		before.replace("expect(n).toBeTruthy()", "{}"),
	])
		assert.throws(() => checkPolicy(path, after, before), /Removed/);
	for (const call of ["it.skip", "describe.only", 'test["skip"]', "it.todo", "test.skipIf"])
		assert.throws(() => checkPolicy(path, `${call}("example")`), /Disabled/);
	assert.throws(() => checkPolicy(path, 'it("example", {skip:true}, () => {})'), /Disabled/);
	checkPolicy(path, before.replace("1,2", "1,2,3"), before);
});

test("web boundaries reject direct network, server values, persistent storage and ad hoc colors", () => {
	const view = "web/src/presentation/item.tsx";
	for (const bad of [
		"fetch('/api')",
		"localStorage.setItem('x',value)",
		'import {hc} from "hono/client"',
		'import {webRouter} from "../../../src/presentation/router/web"',
		"<p style={{color:x}}/>",
		'<p className="text-red-500"/>',
		'<p className="bg-[#abc]"/>',
		'import("../infrastructure/api")',
		"<p dangerouslySetInnerHTML={html}/>",
	])
		assert.throws(() => checkPolicy(view, bad));
	checkPolicy(view, '<p className="text-primary"/>');
	const api = "web/src/infrastructure/api.ts";
	checkPolicy(api, 'import type {WebApi} from "../../../src/presentation/router/web"');
	assert.throws(() =>
		checkPolicy(api, 'import {webRouter} from "../../../src/presentation/router/web"'),
	);
});

test("permits only the public data type at the Web contract boundary", () => {
	const path = "web/src/domain/api.ts";
	const declaration = 'import type { WebData } from "../../../src/presentation/router/web-data"';
	checkPolicy(path, declaration);
	for (const invalid of [
		declaration.replace("import type", "import"),
		declaration.replace("WebData", "Internal as WebData"),
		declaration.replace("WebData", "WebData, Internal"),
		declaration.replace("WebData", "WebApi").replace("web-data", "web"),
		declaration.replace("presentation/router/web-data", "application/ports/calendar-accounts"),
	])
		assert.throws(() => checkPolicy(path, invalid));
	for (const other of [
		"domain/family",
		"application/briefings",
		"infrastructure/api",
		"presentation/view",
	])
		assert.throws(() => checkPolicy(`web/src/${other}.ts`, declaration));
});

test("static assets must pass through the authenticated Worker, including navigation requests", () => {
	const { config, error } = ts.readConfigFile("wrangler.jsonc", ts.sys.readFile);
	assert.equal(error, undefined);
	assert.equal(config.assets.run_worker_first, true);
	assert.equal(config.assets.binding, "ASSETS");
	assert.equal(config.assets.directory, "./web/static");
	assert.equal(config.assets.html_handling, "none");
});
test("keeps raw personal balance queries out of family features", () => {
	assert.throws(
		() => checkPolicy("src/bootstrap/web.ts", "SELECT * FROM family_asset_funds"),
		/Balance SQL/,
	);
	assert.throws(
		() => checkPolicy("src/bootstrap/web.ts", "SELECT * FROM family_asset_spending"),
		/Balance SQL/,
	);
	assert.throws(
		() => checkPolicy("src/bootstrap/web.ts", "SELECT * FROM family_asset_household"),
		/Balance SQL/,
	);
	assert.throws(
		() => checkPolicy("src/bootstrap/web.ts", "SELECT * FROM family_asset_review"),
		/Balance SQL/,
	);
	const sql = "SELECT * FROM private_balance_records";
	assert.throws(() => checkPolicy("src/infrastructure/memory/history.ts", sql), /Balance SQL/);
	checkPolicy("src/infrastructure/persistence/d1/assets.ts", sql);
	assert.throws(
		() => checkPolicy("src/bootstrap/briefings.ts", "SELECT * FROM family_asset_settings"),
		/Balance SQL/,
	);
});
