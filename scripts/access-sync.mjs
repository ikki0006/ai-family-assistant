function settings(raw) {
	if (!raw) return;
	try {
		const value = JSON.parse(raw);
		if (value && typeof value === "object" && !Array.isArray(value)) return value;
	} catch {
		// JSON parse errors can contain excerpts of the secret.
	}
	throw new Error("Access SecretにはJSONオブジェクトを指定してください。");
}

function email(value) {
	return typeof value === "string" && /^[^@,\s]+@[^@,\s]+\.[^@,\s]+$/.test(value);
}

function withProvider(app, common) {
	if (!app) return;
	if (app.google_idp_id && common && app.google_idp_id !== common.google_idp_id)
		throw new Error("共通設定と既存のGoogle IdPが一致しません。");
	const id = common?.google_idp_id ?? app.google_idp_id;
	if (typeof id !== "string" || !/^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(id))
		throw new Error("Google IdPのUUIDを確認してください。");
	return JSON.stringify({ ...app, google_idp_id: id });
}

export function accessInputs(env) {
	const common = settings(env.ACCESS_COMMON);
	const mcp = settings(env.MCP_ACCESS || env.BALANCE_ACCESS);
	const web = settings(env.WEB_ACCESS);
	const asset = settings(env.ASSET_MCP_ACCESS);
	if (asset && (!common || !email(asset.email) || typeof asset.redirect_uri !== "string"))
		throw new Error("TF_ACCESS_COMMON と TF_ASSET_MCP_ACCESS の設定を確認してください。");
	if (common && (typeof common.team !== "string" || !/^[a-z0-9-]{1,63}$/.test(common.team)))
		throw new Error("TF_ACCESS_COMMON のteamにはチーム名のみを指定してください。");
	if (env.MCP_ACCESS && !common) throw new Error("TF_ACCESS_COMMON が必要です。");
	if (mcp && (!email(mcp.email) || typeof mcp.redirect_uri !== "string"))
		throw new Error("MCPのemailとredirect_uriを確認してください。");
	if (web && (!Array.isArray(web.emails) || !web.emails.length || !web.emails.every(email)))
		throw new Error("Webのemailsには家族のメール一覧を指定してください。");
	return {
		team: common?.team,
		balance: withProvider(mcp, common),
		asset: withProvider(asset, common),
		web: withProvider(web, common),
	};
}

function workerSecrets({ team, balance, web, asset }, outputs) {
	const mcpAud = outputs.balance_access_aud?.value;
	const webAud = outputs.web_access_aud?.value;
	const assetAud = outputs.asset_access_aud?.value;
	const auds = [mcpAud, webAud, assetAud].filter(Boolean);
	if (new Set(auds).size !== auds.length) throw new Error("AccessのAUDが重複しています。");
	const secrets = {};
	function add(name, text) {
		if (typeof text !== "string" || !text.trim())
			throw new Error("AccessのTerraform出力が不足しています。");
		secrets[name] = { name, type: "secret_text", text };
	}
	if (asset) {
		add("ASSET_MCP_ACCESS_TEAM", team);
		add("ASSET_MCP_ACCESS_AUD", assetAud);
		add("ASSET_MCP_ACCESS_EMAIL", JSON.parse(asset).email);
		add("ASSET_MCP_RESOURCE", outputs.asset_mcp_resource?.value);
	}
	if (balance) {
		add("MCP_ACCESS_TEAM", team);
		add("MCP_ACCESS_AUD", mcpAud);
		add("MCP_ACCESS_EMAIL", JSON.parse(balance).email);
	}
	if (web) {
		add("WEB_ACCESS_TEAM", team);
		add("WEB_ACCESS_AUD", webAud);
		add("WEB_ACCESS_EMAILS", [...new Set(JSON.parse(web).emails)].join(","));
	}
	return secrets;
}

export async function syncAccess(env, inputs, terraform, report, request = fetch) {
	if (!inputs.balance && !inputs.web && !inputs.asset) return;
	if (!inputs.team) {
		report("旧設定のためWorker同期は無効です。TF_ACCESS_COMMON を登録してください。");
		return;
	}
	const targets = [inputs.balance && "MCP", inputs.asset && "資産MCP", inputs.web && "Web"]
		.filter(Boolean)
		.join(", ");
	report(`apply時にWorkerのAccess Secretを同期します（${targets}、差分なしでも実行）。`);
	if (env.OPERATION !== "apply") return;
	const outputs = JSON.parse(terraform("output", "-json"));
	const secrets = workerSecrets(inputs, outputs);
	const worker = outputs.worker_name?.value;
	if (typeof worker !== "string" || !/^[a-z0-9-]+$/.test(worker))
		throw new Error("対象Workerを確認できません。");
	const url = `https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/workers/scripts/${worker}/secrets-bulk`;
	try {
		const response = await request(url, {
			method: "PATCH",
			headers: {
				Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}`,
				"Content-Type": "application/merge-patch+json",
			},
			body: JSON.stringify({ secrets }),
			redirect: "error",
			signal: AbortSignal.timeout(30000),
		});
		if (!response.ok || (await response.json()).success !== true) throw new Error();
	} catch {
		throw new Error(
			"Terraform処理後のWorker Secret同期に失敗しました。権限とデプロイ状態を確認してapplyを再実行してください。",
		);
	}
	report("WorkerのAccess Secretを同期しました。");
}
