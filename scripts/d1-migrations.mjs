import { execFileSync } from "node:child_process";
import { appendFileSync, readdirSync } from "node:fs";

export function migrate(env, files, wrangler, report) {
	const { OPERATION, CONFIRMATION, GITHUB_SHA } = env;
	if (env.GITHUB_REF !== "refs/heads/main" || !GITHUB_SHA || !["list", "apply"].includes(OPERATION))
		throw new Error("main から list または apply を実行してください。");
	if (!env.CLOUDFLARE_ACCOUNT_ID || !env.CLOUDFLARE_API_TOKEN)
		throw new Error(
			"production-d1 の CLOUDFLARE_ACCOUNT_ID と CLOUDFLARE_D1_API_TOKEN を確認してください。",
		);
	if (!files.length || files.some((name) => !/^\d{4}_[a-z0-9_]+\.sql$/.test(name)))
		throw new Error("migrations/ のSQLファイルを確認してください。");

	// Wrangler migrations list can create the tracking table. Preview must only read it.
	function pending() {
		const result = JSON.parse(
			wrangler(
				"execute",
				"DB",
				"--remote",
				"--json",
				"--command",
				"SELECT name FROM d1_migrations ORDER BY id",
			),
		);
		const rows = result[0]?.results;
		if (
			result.length !== 1 ||
			result[0].success !== true ||
			!Array.isArray(rows) ||
			rows.some((r) => !files.includes(r.name))
		)
			throw new Error("本番D1の履歴と migrations/ を照合できません。");
		const applied = new Set(rows.map((r) => r.name));
		return files.filter((name) => !applied.has(name));
	}

	const names = pending();
	report(
		`## 本番D1 未適用 ${names.length} 件\n\nmain \`${GITHUB_SHA}\`\n\n${names.map((name) => `- ${name}`).join("\n")}`,
	);
	if (!names.length) return;
	const expected = `APPLY ${GITHUB_SHA} ${names.join(",")}`;
	if (OPERATION === "list") {
		report(
			`全件を適用する場合は apply の confirmation に次の文字列を入力してください。\n\n\`\`\`\n${expected}\n\`\`\``,
		);
		return;
	}
	if (CONFIRMATION !== expected)
		throw new Error("確認文字列が一致しません。list からやり直してください。");
	wrangler("migrations", "apply", "DB", "--remote");
	if (pending().length) throw new Error("未適用のSQLが残っています。list で確認してください。");
	report("適用後の未適用件数は0件です。");
}

if (import.meta.main) {
	migrate(
		process.env,
		readdirSync("migrations")
			.filter((name) => name.endsWith(".sql"))
			.sort(),
		(...args) =>
			execFileSync("node_modules/.bin/wrangler", ["d1", ...args], {
				encoding: "utf8",
				stdio: ["ignore", args.includes("--json") ? "pipe" : "inherit", "inherit"],
			}),
		(text) => appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n\n`),
	);
}
