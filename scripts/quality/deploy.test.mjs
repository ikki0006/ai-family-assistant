import assert from "node:assert/strict";
import test from "node:test";
import { deploy } from "../deploy.mjs";

const main = { WORKERS_CI_BRANCH: "main" };
const worker = ["deploy", "--no-bundle", "dist/index.js"];
const migrate = ["d1", "migrations", "apply", "DB", "--remote"];

test("main applies pending D1 migrations before publishing the built Worker", () => {
	const calls = [];
	deploy(main, [], (...args) => calls.push(args));
	assert.deepEqual(calls, [migrate, worker]);
});

test("a migration failure stops publication", () => {
	const calls = [];
	assert.throws(
		() =>
			deploy(main, [], (...args) => {
				calls.push(args);
				throw new Error("D1 failed");
			}),
		/D1 failed/,
	);
	assert.deepEqual(calls, [migrate]);
});

test("local deploy and dry runs do not migrate production D1", () => {
	const calls = [];
	deploy({}, [], (...args) => calls.push(args));
	deploy(main, ["--dry-run"], (...args) => calls.push(args));
	assert.deepEqual(calls, [worker, [...worker, "--dry-run"]]);
});

test("Workers Builds rejects other or unknown branches before writing", () => {
	const calls = [];
	for (const env of [{ WORKERS_CI_BRANCH: "feature" }, { WORKERS_CI: "1" }])
		assert.throws(() => deploy(env, [], (...args) => calls.push(args)), /main/);
	assert.deepEqual(calls, []);
});
