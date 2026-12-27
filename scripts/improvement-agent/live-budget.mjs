import { DECISION_MODEL, REVIEW_MODEL, rates, requestModel, usageRow } from "./gateway.mjs";

// Mirror infra/ai.tf. Analytics is sampled and delayed, so keep headroom and
// reserve the entire run on every check, independently of published usage.
const query = `query ($account: string!, $day: Time!, $month: Time!, $now: Time!) {
 viewer { accounts(filter: { accountTag: $account }) {
 day: aiGatewayRequestsAdaptiveGroups(limit: 1, filter: {gateway:"ai-family-assistant", datetime_geq:$day, datetime_leq:$now}) { sum { cost } }
 month: aiGatewayRequestsAdaptiveGroups(limit: 1, filter: {gateway:"ai-family-assistant", datetime_geq:$month, datetime_leq:$now}) { sum { cost } }
 } }
}`;

function spend(rows) {
	if (!Array.isArray(rows) || rows.length !== 1) throw Error();
	const cost = rows[0]?.sum?.cost;
	if (!Number.isFinite(cost) || cost < 0) throw Error();
	return cost;
}

async function checkBudget({ accountId, analyticsToken }, reserve, fetcher) {
	if (!/^[a-f0-9]{32}$/.test(accountId ?? "") || !analyticsToken?.trim()) throw Error();
	const now = Date.now();
	const ago = (days) => new Date(now - days * 86400000).toISOString();
	const response = await fetcher("https://api.cloudflare.com/client/v4/graphql", {
		method: "POST",
		redirect: "error",
		signal: AbortSignal.timeout(10000),
		headers: { Authorization: `Bearer ${analyticsToken}`, "Content-Type": "application/json" },
		body: JSON.stringify({
			query,
			variables: { account: accountId, day: ago(1), month: ago(31), now: ago(0) },
		}),
	});
	if (!response.ok) throw Error();
	const { data, errors } = await response.json();
	const accounts = data?.viewer?.accounts;
	if (
		(errors != null && (!Array.isArray(errors) || errors.length)) ||
		!Array.isArray(accounts) ||
		accounts.length !== 1
	)
		throw Error();
	const [{ day, month }] = accounts;
	if (Math.min(2 - spend(day), 40 - spend(month)) < reserve + 0.1) throw Error();
}

export const maxCalls = 8;
const outputLimit = 512;
const maxBytes = 20000;
function checkUsage(model, result, limit) {
	if (model === DECISION_MODEL) return;
	const row = usageRow(model, "evaluation", result, rates(model));
	if (row.estimatedUsd === null || row.estimatedUsd > limit || row.output > outputLimit)
		throw Error();
}

export function liveBudget(config, model, fetcher = fetch) {
	if (![DECISION_MODEL, REVIEW_MODEL].includes(model)) throw Error();
	const decision = model === DECISION_MODEL;
	const prices = rates(model);
	const perCall = (maxBytes + 1024) * prices.per_token_in + outputLimit * prices.per_token_out;
	const meter = { calls: 0, reserve: perCall * maxCalls, reason: "" };
	async function infer(requested, body) {
		if (meter.reason || requested !== model || meter.calls >= maxCalls) throw Error();
		meter.reason = "評価の入力上限またはモデル設定";
		if (decision && body.model !== model) throw Error();
		if (!decision) body.generationConfig.maxOutputTokens = outputLimit;
		if (Buffer.byteLength(JSON.stringify(body)) > maxBytes) throw Error();
		meter.reason = "共有予算の不足または取得失敗";
		await checkBudget(config, meter.reserve, fetcher);
		meter.reason = "Gatewayの制限・通信失敗または使用量異常";
		meter.calls++;
		const result = await requestModel(config, model, body, decision ? 5000 : 30000, fetcher);
		checkUsage(model, result, perCall);
		meter.reason = "";
		return result;
	}
	return { meter, infer };
}
