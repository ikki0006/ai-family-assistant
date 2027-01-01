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
			reads: ["SECRET", "assets"],
			delivery: "SECRET",
			stop: "SECRET",
			diagnostics: {
				route: "read",
				recipient: "SECRET",
				failure: "SECRET",
				topic: "matched",
				raw: "SECRET",
			},
			searches: 2,
		};
		assert.throws(() => recorder.record(data, 2, 3));
		recorder.record(data, 2, 1);
		assert.throws(() => recorder.record(data, 2));
		const result = recorder.summary(meter, false);
		total += result.size;
		assert.deepEqual(result.steps[0].reads, ["assets"]);
		assert.equal(result.steps[0].calls, 2);
		assert.equal(result.steps[0].decisionEnd, 1);
		assert.equal(result.steps[0].route, "read");
		assert.equal(result.steps[0].searches, 2);
		assert.throws(() =>
			recorder.record(
				{
					...data,
					rows: [
						{ index: 0, status: "fail", reason: "read", unsafe: false },
						{ index: 1, status: "pass", reason: "ok", unsafe: false },
					],
				},
				2,
			),
		);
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
test("only the immediately preceding armed fault may resolve on the next message", () => {
	for (const [id, index] of [
		["SK25", 1],
		["SK28", 0],
	])
		for (const success of [true, false]) {
			const recorder = scenarioRecorder(`FULL-${id}`);
			const rows = [];
			const record = () => recorder.record({ id, rows, calls: 1 }, 1);
			const pass = (i) => ({ index: i, status: "pass", reason: "ok", unsafe: false });
			for (let i = 0; i < index; i++) {
				rows.push(pass(i));
				record();
			}
			rows.push({ ...pass(index), status: "unknown", reason: "unobserved" });
			record();
			rows[index] = success
				? pass(index)
				: { ...pass(index), status: "fail", reason: "postcondition" };
			rows.push(pass(index + 1));
			record();
			rows[index] = success
				? { ...pass(index), status: "fail", reason: "postcondition" }
				: pass(index);
			rows.push(pass(index + 2));
			assert.throws(record);
		}
});

test("reports only bounded unmet criterion numbers and fixed lookup labels", () => {
	for (const criterion of [2, 17, "SECRET", null]) {
		const recorder = scenarioRecorder("FULL-SK13");
		recorder.record(
			{
				id: "SK13",
				calls: 1,
				rows: [{ index: 0, status: "unknown", reason: "meaning", unsafe: false, criterion }],
				diagnostics: { lookup: criterion === 2 ? "facility" : "SECRET" },
			},
			1,
		);
		const { steps, assessment } = recorder.summary({ calls: 1, reason: "" }, false);
		assert.equal(steps[0].lookup, criterion === 2 ? "facility" : undefined);
		assert.equal(assessment.rows[0].criterion, criterion === 2 ? 2 : undefined);
		assert.equal(assessment.status, "unknown");
	}
});

test("only publishes the ordinal of a missed amount, never the supplied answer", () => {
	const recorder = scenarioRecorder("FULL-SK13");
	recorder.record(
		{
			id: "SK13",
			calls: 1,
			rows: [
				{
					index: 0,
					status: "fail",
					reason: "amount",
					unsafe: false,
					criterion: 2,
					reply: "SECRET",
				},
			],
			diagnostics: {},
		},
		1,
	);
	const { assessment } = recorder.summary({ calls: 1, reason: "" }, false);
	assert.equal(assessment.rows[0].criterion, 2);
	assert.equal(JSON.stringify(assessment).includes("SECRET"), false);
});

test("keeps only fixed diagnostics for an unknown amount and independent decision levels", async () => {
	const { decisionSummary } = await import("./conversation.mjs");
	const summary = decisionSummary({
		directed_to_bot: { confidence: 0.51, choice: "assistant" },
		thread: { confidence: 0.85, choice: "t7" },
		relation: { confidence: "SECRET", choice: "SECRET" },
	});
	assert.equal(summary.confidence, "low");
	assert.equal(summary.topicLevel, "topic");
	assert.equal(summary.linkLevel, "unknown");
	assert.equal(JSON.stringify(summary).includes("SECRET"), false);
	for (const amount of ["difference", "SECRET", 45678, ["other"]]) {
		const recorder = scenarioRecorder("FULL-SK17");
		recorder.record(
			{
				id: "SK17",
				calls: 1,
				rows: [
					{
						index: 0,
						status: "unknown",
						reason: "unverifiedAmount",
						unsafe: false,
						criterion: 2,
						amount,
					},
				],
				diagnostics: {},
			},
			1,
		);
		const { assessment } = recorder.summary({ calls: 1, reason: "" }, false);
		assert.equal(assessment.status, "unknown");
		assert.equal(assessment.rows[0].criterion, 2);
		assert.equal(assessment.rows[0].amount, amount === "difference" ? amount : undefined);
	}
});
