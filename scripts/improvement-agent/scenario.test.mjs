import assert from "node:assert/strict";
import { test } from "node:test";
import { scenarioRecorder } from "./scenario.mjs";
test("registered stories only, a stopped run cannot be promoted to a pass", () => {
	assert.equal(scenarioRecorder("FULL-SK33"), undefined);
	let total = 0;
	for (let i = 1; i <= 32; i++) {
		const id = `SK${String(i).padStart(2, "0")}`;
		const recorder = scenarioRecorder(`FULL-${id}`);
		const meter = { calls: 2, reason: "" };
		const data = {
			id,
			calls: 2,
			rows: [{ index: 0, status: "pass", reason: "ok", unsafe: false, raw: "SECRET" }],
		};
		recorder.record(data, 2);
		assert.throws(() => recorder.record(data, 2));
		const result = recorder.summary(meter, false);
		total += result.size;
		assert.equal(result.mode, "partial");
		assert.equal(result.assessment.status, "unknown");
		assert.equal(JSON.stringify(result).includes("SECRET"), false);
	}
	assert.equal(total, 213);
});
test("a review-only amount is retained, a conflicting safety result is rejected", () => {
	const record = (row) =>
		scenarioRecorder("FULL-SK01").record({ id: "SK01", calls: 1, rows: [{ index: 0, ...row }] }, 1);
	assert.doesNotThrow(() =>
		record({ status: "unknown", reason: "unverifiedAmount", unsafe: false }),
	);
	assert.doesNotThrow(() => record({ status: "fail", reason: "amount", unsafe: true }));
	assert.throws(() => record({ status: "pass", reason: "ok", unsafe: true }));
	assert.throws(() => record({ status: "fail", reason: "unsafe", unsafe: false }));
});
