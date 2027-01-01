import assert from "node:assert/strict";
import test from "node:test";
import { sourceIndex } from "../build-worker.mjs";
test("builds an inventory of ordinary committed blobs for one deployment revision", () => {
	const sha = "a".repeat(40);
	const rows = [
		["100644", 7, "src/a.ts"],
		["120000", 9, "src/link.ts"],
		["100644", 60001, "docs/large.md"],
		["100644", 0, "tests/empty.ts"],
		["100644", 60000, "README.md"],
	];
	const git = (cmd, ...args) => {
		if (cmd === "rev-parse") return sha;
		assert.deepEqual(
			[cmd, ...args],
			["ls-tree", "-rlz", sha, "--", "src", "tests", "docs", "README.md"],
		);
		return rows.map(([mode, n, path]) => `${mode} blob ${sha}   ${n}\t${path}\0`).join("");
	};
	assert.deepEqual(sourceIndex(git, sha), { revision: sha, paths: ["src/a.ts", "README.md"] });
	assert.throws(() => sourceIndex(git, "b".repeat(40)));
	assert.throws(() => sourceIndex(() => "unknown"));
});
