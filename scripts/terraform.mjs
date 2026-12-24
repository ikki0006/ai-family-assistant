import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { accessInputs, syncAccess } from "./access-sync.mjs";

async function credentials(env, inputs) {
	const { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token } = env;
	if (!/^[a-f0-9]{32}$/i.test(account ?? "") || !token)
		throw new Error("CLOUDFLARE_ACCOUNT_ID と CLOUDFLARE_API_TOKEN を確認してください。");
	const response = await fetch("https://api.cloudflare.com/client/v4/user/tokens/verify", {
		headers: { Authorization: `Bearer ${token}` },
		redirect: "error",
		signal: AbortSignal.timeout(10000),
	});
	const { result } = await response.json();
	if (!response.ok || result?.status !== "active" || !result.id)
		throw new Error("Cloudflare User API Token を検証できません。");
	const secret = createHash("sha256").update(token).digest("hex");
	process.stdout.write(`::add-mask::${result.id}\n::add-mask::${secret}\n`);
	return {
		...env,
		TF_IN_AUTOMATION: "1",
		TF_INPUT: "0",
		TF_VAR_account_id: account,
		...(inputs.balance ? { TF_VAR_balance_access: inputs.balance } : {}),
		...(inputs.web ? { TF_VAR_web_access: inputs.web } : {}),
		AWS_ACCESS_KEY_ID: result.id,
		AWS_SECRET_ACCESS_KEY: secret,
		AWS_SESSION_TOKEN: undefined,
		AWS_PROFILE: undefined,
	};
}

function describe({ address, change }) {
	const before = change.before ?? {};
	const after = change.after ?? {};
	const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
		(key) => !isDeepStrictEqual(before[key], after[key]),
	);
	return `- \`${address}\` — ${change.actions.join(" → ")} ${keys.join(", ")}`;
}

export function execute(env, terraform, report) {
	const { OPERATION, GITHUB_REF, CLOUDFLARE_ACCOUNT_ID } = env;
	if (GITHUB_REF !== "refs/heads/main" || !["plan", "apply"].includes(OPERATION))
		throw new Error("main から plan または apply を指定してください。");
	terraform(
		"init",
		"-lockfile=readonly",
		`-backend-config=endpoints={s3="https://${CLOUDFLARE_ACCOUNT_ID}.r2.cloudflarestorage.com"}`,
	);
	terraform("validate");
	const resources = terraform("state", "list").trim().split("\n");
	if (
		!resources.includes("cloudflare_worker.bot") ||
		!resources.includes("cloudflare_d1_database.family")
	)
		throw new Error("R2の本番stateにWorkerまたはD1が見つかりません。");
	if (
		!env.TF_VAR_balance_access &&
		resources.includes("cloudflare_zero_trust_access_application.balances[0]")
	)
		throw new Error(
			"既存のAccess設定を維持するため、TF_MCP_ACCESS に現在の設定を登録してください。",
		);
	if (
		!env.TF_VAR_web_access &&
		resources.includes("cloudflare_zero_trust_access_application.web[0]")
	)
		throw new Error("既存のWeb設定を維持するため、TF_WEB_ACCESS に現在の設定を登録してください。");
	terraform("plan", "-lock-timeout=2m", `-out=${env.TF_DATA_DIR}/production.tfplan`);
	const plan = JSON.parse(terraform("show", "-json", `${env.TF_DATA_DIR}/production.tfplan`));
	const changes = (plan.resource_changes ?? []).filter((r) => !r.change.actions.includes("no-op"));
	report(`## Terraform ${OPERATION}\n\n${changes.map(describe).join("\n") || "リソース変更なし"}`);
	if (OPERATION === "apply" && plan.applyable) {
		terraform("apply", "-lock-timeout=2m", `${env.TF_DATA_DIR}/production.tfplan`);
		report("適用が完了しました。");
	}
}

function run(env, ...args) {
	// Terraform output may contain state, private attributes or provider credentials.
	const result = spawnSync("terraform", ["-chdir=infra", ...args], {
		env,
		encoding: "utf8",
		maxBuffer: 16 * 1024 * 1024,
	});
	if (result.status !== 0)
		throw new Error(
			`terraform ${args[0]} が失敗しました。R2・Cloudflareの権限、stateのロック、設定を確認してください。`,
		);
	return result.stdout;
}

if (import.meta.main) {
	process.umask(0o077);
	const inputs = accessInputs(process.env);
	const env = await credentials(process.env, inputs);
	env.TF_DATA_DIR = mkdtempSync(join(tmpdir(), "terraform-"));
	try {
		const terraform = (...args) => run(env, ...args);
		const report = (text) => appendFileSync(env.GITHUB_STEP_SUMMARY, `${text}\n\n`);
		execute(env, terraform, report);
		await syncAccess(env, inputs, terraform, report);
	} finally {
		rmSync(env.TF_DATA_DIR, { recursive: true, force: true });
	}
}
