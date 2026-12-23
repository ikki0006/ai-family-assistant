import assert from "node:assert/strict";
import test from "node:test";
import { biomeErrors, typeErrors } from "./diagnostics.mjs";

test("extracts code diagnostics without including raw checker output or source", () => {
	const path = "src/application/example.ts";
	const entry = {
		severity: "error",
		category: "lint/style/test",
		description: "fix",
		location: {
			path: { file: path },
			span: [10, 20],
			sourceCode: "private",
		},
	};
	assert.deepEqual(biomeErrors(JSON.stringify({ diagnostics: [entry] })), [
		{ path, message: "lint/style/test at byte 10: fix" },
	]);
	assert.deepEqual(typeErrors(`private\n${path}(4,2): error TS1005: expected\nother`), [
		{ path, message: "4,2 TS1005: expected" },
	]);
	assert.throws(() =>
		biomeErrors(JSON.stringify({ diagnostics: [{ ...entry, category: "internalError" }] })),
	);
});
