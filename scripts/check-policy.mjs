import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { checkPolicy } from "./quality/policy.mjs";

const git = (...args) =>
	execFileSync("git", args, { encoding: "utf8" }).split("\0").filter(Boolean);
const paths = git("ls-files", "-z", "--cached", "--others", "--exclude-standard", "src", "tests");
const changed = git("diff", "--name-only", "-z", "HEAD", "--", "tests");
for (const path of new Set([...paths, ...changed])) {
	if (!/^(src\/.*\.ts|tests\/.*\.test\.ts)$/.test(path)) continue;
	try {
		const original =
			changed.includes(path) && git("ls-tree", "-z", "HEAD", "--", path).length
				? execFileSync("git", ["show", `HEAD:${path}`], { encoding: "utf8" })
				: undefined;
		checkPolicy(path, existsSync(path) ? readFileSync(path, "utf8") : "", original);
	} catch (error) {
		process.stderr.write(`${path}: ${error.message}\n`);
		process.exitCode = 1;
	}
}
