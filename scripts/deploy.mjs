import { execFileSync } from "node:child_process";
import { statSync } from "node:fs";

export function deploy(env, args, run) {
	const worker = ["deploy", "--no-bundle", "dist/index.js"];
	if (args.includes("--dry-run")) return run(...worker, ...args);
	if (env.WORKERS_CI_BRANCH || env.WORKERS_CI) {
		if (env.WORKERS_CI_BRANCH !== "main" || args.length)
			throw new Error("Workers Builds は main から引数なしで配備してください。");
		run("d1", "migrations", "apply", "DB", "--remote");
	}
	run(...worker, ...args);
}

if (import.meta.main) {
	if (!statSync("dist/index.js").size) throw new Error("先に pnpm build を実行してください。");
	deploy(process.env, process.argv.slice(2), (...args) =>
		execFileSync("wrangler", args, { stdio: "inherit" }),
	);
}
