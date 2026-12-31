import assert from "node:assert/strict";
import test from "node:test";
import { generateFiles } from "./openai.mjs";
const input = {
	accountId: "a".repeat(32),
	gatewayId: "ai-family-assistant",
	token: "private-token",
	specification: "Make replies concise",
	sources: ["src/application/prompts/example.ts\nexport const text='example';"],
};
const files = [
	{ path: "src/application/prompts/example.ts", content: "export const text='short';" },
];
function response(text, status = "completed") {
	return Response.json({
		status,
		output: [
			{ type: "reasoning" },
			{ type: "message", status: "completed", content: [{ type: "output_text", text }] },
		],
	});
}
test("uses stored OpenAI key through budget Gateway, with bounded generation and no logs", async () => {
	let calls = 0;
	const result = await generateFiles(input, async (url, options) => {
		calls++;
		assert.match(
			url,
			/gateway\.ai\.cloudflare\.com\/v1\/a{32}\/ai-family-assistant\/openai\/responses$/,
		);
		assert.equal(options.headers["cf-aig-authorization"], "Bearer private-token");
		assert.equal(options.headers["cf-aig-byok-alias"], "default");
		assert.equal(options.headers["cf-aig-collect-log"], "false");
		const body = JSON.parse(options.body);
		assert.equal(body.max_output_tokens, 16000);
		assert.equal(body.model, "gpt-6.3-astra");
		assert.equal(body.reasoning.effort, "high");
		assert.equal(body.store, false);
		assert.equal(options.headers.Authorization, undefined);
		return response(
			JSON.stringify([{ path: files[0].path, edits: [{ old: "example", new: "short" }] }]),
		);
	});
	assert.equal(result[0].content, files[0].content);
	assert.equal(calls, 1);
});
test("rejects incomplete, malformed and forbidden modifications without leaking output", async () => {
	for (const result of [
		response("private-text"),
		Response.json({
			status: "completed",
			output: [
				{
					type: "message",
					status: "completed",
					content: [{ type: "refusal", refusal: "private" }],
				},
			],
		}),
		response(JSON.stringify(files), "incomplete"),
		response("[]"),
		response(JSON.stringify([{ path: ".github/workflows/x.yml", content: "bad" }])),
	]) {
		await assert.rejects(() => generateFiles(input, async () => result), /Improvement/);
	}
});
test("does not retry or fall back when budget, authorization or transport fails", async () => {
	for (const status of [401, 402, 429, 500]) {
		let calls = 0;
		await assert.rejects(
			() =>
				generateFiles(input, async () => {
					calls++;
					return new Response("private-body", { status });
				}),
			new RegExp(`\\(${status}\\)`),
		);
		assert.equal(calls, 1);
	}
	await assert.rejects(
		() =>
			generateFiles(input, async () => {
				throw new Error("private-token");
			}),
		/transport failed or timed out/,
	);
});
test("rejects invalid destinations and unbounded input before network access", async () => {
	let calls = 0;
	const fetcher = async () => {
		calls++;
		return response(JSON.stringify(files));
	};
	for (const invalid of [
		{ gatewayId: "../other" },
		{ gatewayId: "other-gateway" },
		{ accountId: "invalid" },
		{ token: "" },
		{ sources: ["x".repeat(80001)] },
	])
		await assert.rejects(() => generateFiles({ ...input, ...invalid }, fetcher));
	assert.equal(calls, 0);
});

test("applies small exact edits and rejects ambiguous or unseen sources", async () => {
	const change = { path: files[0].path, edits: [{ old: "'example'", new: "'short'" }] };
	const result = await generateFiles(input, async () => response(JSON.stringify([change])));
	assert.equal(result[0].content, "export const text='short';");
	for (const invalid of [
		{ ...change, edits: [{ old: "missing", new: "x" }] },
		{ ...change, path: "src/application/other.ts" },
		{ ...change, edits: [{ old: "", new: "x" }] },
	])
		await assert.rejects(
			() => generateFiles(input, async () => response(JSON.stringify([invalid]))),
			/Improvement|Invalid/,
		);
	await assert.rejects(
		() =>
			generateFiles({ ...input, sources: [`${files[0].path}\nxx`] }, async () =>
				response(JSON.stringify([{ ...change, edits: [{ old: "x", new: "y" }] }])),
			),
		/exactly once/,
	);
});

test("replans an unmatched first edit once without blindly applying a guess", async () => {
	const bodies = [];
	const result = await generateFiles(input, async (_, options) => {
		bodies.push(JSON.parse(JSON.parse(options.body).input));
		return response(
			JSON.stringify([
				{
					path: files[0].path,
					edits: [{ old: bodies.length === 1 ? "missing" : "example", new: "short" }],
				},
			]),
		);
	});
	assert.equal(bodies.length, 2);
	assert.match(bodies[1].repair.editError, /unique/);
	assert.deepEqual(bodies[1].sources, input.sources);
	assert.equal(result[0].content, files[0].content);
	let calls = 0;
	await assert.rejects(
		() =>
			generateFiles(input, async () => {
				calls++;
				return response(
					JSON.stringify([{ path: files[0].path, edits: [{ old: "absent", new: "short" }] }]),
				);
			}),
		/exactly once/,
	);
	assert.equal(calls, 2);
});
