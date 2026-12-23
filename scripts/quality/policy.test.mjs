import assert from "node:assert/strict";
import test from "node:test";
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
