import assert from "node:assert/strict";
import test from "node:test";
import { loadSources, selectSources } from "./context.mjs";
const config = {
	accountId: "a".repeat(32),
	gatewayId: "ai-family-assistant",
	token: "fictional",
	specification: "Improve a fictional feature",
};
const paths = ["src/application/memory/example.ts", "tests/unit/example.test.ts"];
const response = (value) =>
	Response.json({
		candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify(value) }] } }],
	});
test("uses relevant selected paths and never silently truncates files", async () => {
	const selected = await selectSources(config, paths, async () => response([paths[1], paths[0]]));
	assert.deepEqual(selected, [paths[1], paths[0]]);
	assert.deepEqual(
		await loadSources(selected, async () => "complete"),
		selected.map((p) => `${p}\ncomplete`),
	);
	await assert.rejects(() => loadSources(selected, async () => "x".repeat(50000)), /80000/);
});
test("rejects unknown, duplicate and unsafe source choices", async () => {
	for (const value of [[], [".env"], [paths[0], paths[0]], Array(13).fill(paths[0])])
		await assert.rejects(
			() => selectSources(config, paths, async () => response(value)),
			/Source selection/,
		);
});

import { requireRegressionPair } from "../quality/policy.mjs";
test("generated fixes need an asserted reproduction and an asserted counterexample beyond baseline", () => {
	const reproduce = 'it("再現：不足",()=>expect(reply).toBe("確認"));';
	const counter = 'it("反例：辞退",()=>expect(writes).toBe(0));';
	const check = (content, base = "") =>
		requireRegressionPair([{ path: paths[1], content }], () => base);
	check(reproduce + counter);
	assert.throws(() => check(`describe("再現：不足",()=>{${counter}});`));
	assert.throws(() => check(reproduce + counter, counter));
	assert.throws(() => check(`${reproduce}it("反例：辞退",()=>{});`));
	assert.throws(() => check(`//${reproduce}${counter}`));
	assert.throws(() =>
		requireRegressionPair([{ path: paths[0], content: reproduce + counter }], () => ""),
	);
});
