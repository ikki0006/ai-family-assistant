import assert from "node:assert/strict";
import test from "node:test";
import { checkReview, improve } from "./review.mjs";

const path = "src/application/agent/example.ts";
const config = {
	accountId: "a".repeat(32),
	gatewayId: "ai-family-assistant",
	token: "fictional",
	specification: "Confirm before writing",
	guidance: "repository rules",
	sources: [`${path}\noriginal`],
};
const edit = (value) => [{ path, edits: [{ old: "original", new: value }] }];
const clean = { findings: [], scenarios: [{ input: "まだ登録しないで", expected: "登録しない" }] };
const issue = { ...clean, findings: [{ path, evidence: "unsafe", reason: "確認なしで書き込む" }] };
function mock(...values) {
	const calls = [];
	return {
		calls,
		fetch: async (_url, options) => {
			const body = JSON.parse(options.body);
			const editing = calls.length % 2 === 0;
			if (editing) assert.equal(body.model, "gpt-6.3-astra");
			else assert.match(_url, /google-ai-studio.*gemini-3\.8-flash/);
			calls.push(JSON.parse(editing ? body.input : body.contents[0].parts[0].text));
			const value = values.shift();
			if (value === 429) return new Response(null, { status: 429 });
			if (editing)
				return Response.json({
					status: "completed",
					output: [
						{
							type: "message",
							status: "completed",
							content: [{ type: "output_text", text: JSON.stringify(value) }],
						},
					],
				});
			return Response.json({
				candidates: [
					{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify(value) }] } },
				],
			});
		},
	};
}
test("reviews the actual candidate and rejects changes after approval", async () => {
	const api = mock(edit("ok"), clean);
	const { files, report } = await improve(config, api.fetch);
	assert.equal(api.calls.length, 2);
	assert.equal(api.calls[1].candidate[0].content, "ok");
	assert.equal(api.calls[1].guidance, config.guidance);
	checkReview(files, report);
	assert.throws(() => checkReview(files, { ...report, final: issue }));
	files[0].content = "changed";
	assert.throws(() => checkReview(files, report));
});
test("repairs once against originals and reviews the repaired candidate", async () => {
	const api = mock(edit("unsafe"), issue, edit("safe"), clean);
	const { files, report } = await improve(config, api.fetch);
	assert.deepEqual(api.calls[2].repair.findings, issue.findings);
	assert.deepEqual(api.calls[2].sources, config.sources);
	assert.equal(api.calls[3].candidate[0].content, "safe");
	assert.equal(report.rounds, 2);
	checkReview(files, report);
});
test("blocks unresolved findings and never retries invalid reviews or gateway failures", async () => {
	const api = mock(edit("unsafe"), issue, edit("unsafe again"), issue);
	const result = await improve(config, api.fetch);
	assert.equal(result.files, undefined);
	assert.equal(api.calls.length, 4);
	for (const invalid of [issue, { findings: [], scenarios: [] }, null, 429]) {
		const failed = mock(edit("safe"), invalid);
		await assert.rejects(improve(config, failed.fetch));
		assert.equal(failed.calls.length, 2);
	}
});

test("validation repair reuses the original context and gets exactly one fresh review", async () => {
	const first = await improve(config, mock(edit("unsafe"), issue, edit("typed"), clean).fetch);
	const previous = { ...first, diagnostics: [{ path, message: "1,1 TS2322: wrong type" }] };
	const api = mock(edit("fixed"), clean);
	const final = await improve(config, api.fetch, previous);
	assert.equal(api.calls.length, 2);
	assert.equal(api.calls[0].repair.candidate[0].content, "typed");
	assert.deepEqual(api.calls[0].repair.diagnostics, previous.diagnostics);
	assert.equal(api.calls[1].candidate[0].content, "fixed");
	assert.equal(final.report.rounds, 3);
	checkReview(final.files, final.report);
	await assert.rejects(improve(config, api.fetch, final), /already used/);
	const failed = mock(edit("unsafe"), issue);
	assert.equal((await improve(config, failed.fetch, previous)).files, undefined);
	assert.equal(failed.calls.length, 2);
	for (const diagnostics of [
		[],
		[{ path: ".env", message: "secret" }],
		[{ path, message: "x".repeat(401) }],
	])
		await assert.rejects(improve(config, api.fetch, { ...previous, diagnostics }), /diagnostic/);
	assert.equal(api.calls.length, 2);
});
