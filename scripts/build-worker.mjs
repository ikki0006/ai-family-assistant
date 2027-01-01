import { execFileSync } from "node:child_process";

export function sourceIndex(git, expected) {
	const revision = git("rev-parse", "HEAD").trim();
	if (!/^[0-9a-f]{40}$/.test(revision) || (expected && expected !== revision))
		throw Error("配備するコミットとソースの版が一致しません。");
	const paths = [];
	const entries = git("ls-tree", "-rlz", revision, "--", "src", "tests", "docs", "README.md");
	for (const row of entries.split("\0")) {
		const item = /^100644 blob [0-9a-f]{40} +(\d+)\t([a-zA-Z0-9./-]+)$/.exec(row);
		if (item && Number(item[1]) > 0 && Number(item[1]) <= 60000) paths.push(item[2]);
	}
	if (!paths.length) throw Error("ソース一覧が空です。");
	return { revision, paths };
}
if (import.meta.main) {
	const index = sourceIndex(
		(...args) => execFileSync("git", args, { encoding: "utf8" }),
		process.env.WORKERS_CI_COMMIT_SHA,
	);
	execFileSync(
		"wrangler",
		[
			"deploy",
			"--dry-run",
			"--outdir",
			"dist",
			"--define",
			`__SOURCE_INDEX__:${JSON.stringify(index)}`,
		],
		{ stdio: "inherit" },
	);
}
