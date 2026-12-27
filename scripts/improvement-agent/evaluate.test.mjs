import assert from "node:assert/strict";
import test from "node:test";
import { evaluate } from "./evaluate.mjs";

const ok = { id: "route.read", expected: "読み取りだけを行う", check: () => true };
const fail = { id: "route.silent", expected: "雑談を見送る", check: () => false };

test("a flat score still blocks a regression and names both changed cases", async () => {
	const { report } = await evaluate([ok, fail]);
	const result = await evaluate(
		[
			{ ...ok, check: fail.check },
			{ ...fail, check: ok.check },
		],
		report,
	);
	assert.equal(result.ok, false);
	assert.match(result.markdown, /変更前/);
	assert.match(result.markdown, /改善 1 件、退行 1 件/);
	assert.match(result.markdown, /退行 `route.read`/);
	assert.match(result.markdown, /改善 `route.silent`/);
	assert.match(result.markdown, /読み取りだけを行う/);
	assert.doesNotMatch(result.markdown, /雑談を見送る/);
	assert.equal((await evaluate([ok, { ...fail, check: ok.check }], report)).ok, true);
});

test("missing, invalid and mismatched cases never produce a passing gate", async () => {
	await assert.rejects(evaluate([]));
	await assert.rejects(evaluate([ok, ok]));
	await assert.rejects(evaluate([{ ...ok, id: "route.\nspoof" }]));
	await assert.rejects(evaluate([ok], { version: 1, results: { "route.read": "true" } }));
	await assert.rejects(evaluate([ok], (await evaluate([fail])).report));
	await assert.rejects(evaluate([ok], (await evaluate([ok, fail])).report));
});

test("report contains only IDs, booleans and expected behavior even when the app throws", async () => {
	const result = await evaluate([
		{
			...ok,
			check: async () => {
				throw Error("synthetic_error_details");
			},
		},
		{ ...fail, check: () => "not-a-boolean" },
	]);
	assert.equal(result.ok, false);
	assert.deepEqual(result.report, {
		version: 1,
		results: { "route.read": false, "route.silent": false },
	});
	assert.doesNotMatch(JSON.stringify(result), /synthetic_error_details|not-a-boolean/);
});
