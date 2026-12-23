import assert from "node:assert/strict";
import test from "node:test";
import { currentDecisions, decisionContext } from "../adr-context.mjs";

const header = "## 現在の判断を探す\n| ADR | terms | rule |\n| --- | --- | --- |\n";
const row = "| [0002](0002-example.md) | foo | Keep this rule. |";
const accepted = () => "## Status\n\nAccepted\n\n## Decision\n\nOld details";

test("only active summaries reach model context, never history or ADR bodies", () => {
	const index = `${header}${row}\n## 判断の履歴\n${row}`;
	const entries = currentDecisions(index, accepted);
	assert.deepEqual(decisionContext(["src/foo.ts"], entries), ["ADR-0002: Keep this rule."]);
	assert.deepEqual(decisionContext(["src/foobar.ts"], entries), []);
	for (const status of ["Superseded", "Deprecated", "Proposed", "AcceptedInvalid"])
		assert.throws(() => currentDecisions(index, () => `## Status\n\n${status}`), /Inactive/);
});

test("invalid index cannot introduce arbitrary paths, duplicates or oversized summaries", () => {
	for (const body of [
		"",
		row.replace("0002-example", "../secret"),
		row.replace("[0002]", "[0001]"),
		`${row}\n${row}`,
		row.replace("Keep this rule.", "x".repeat(181)),
	])
		assert.throws(() => currentDecisions(header + body, accepted));
});

test("selected path priority, unique decisions and three-summary limit", () => {
	const path = "src/application/balances/manage-balances.ts";
	const paths = [path, path, "src/application/agent/line-tools.ts", "src/core/foo.ts"];
	assert.deepEqual(
		decisionContext(paths).map((line) => line.slice(0, 8)),
		["ADR-0031", "ADR-0035", "ADR-0034"],
	);
	assert.deepEqual(decisionContext(["src/application/health/get-health.ts"]), []);
});

test("local improvement agent paths do not select LINE agent rules", () => {
	const lines = decisionContext(["scripts/improvement-agent/generate.mjs"]);
	assert.deepEqual(
		lines.map((line) => line.slice(0, 8)),
		["ADR-0024", "ADR-0036", "ADR-0018"],
	);
});
