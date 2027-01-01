import budget from "../../infra/ai-budget.json" with { type: "json" };
import { DECISION_MODEL, REVIEW_MODEL, rates, requestModel, usageRow } from "./gateway.mjs";

// Analytics is sampled and delayed, so keep headroom and
// also count local usage even when Analytics may already include it.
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

async function checkBudget({ accountId, token }, meter, fetcher, reserve) {
	meter.reason = "CF_IMPROVEMENT_GATEWAY_TOKEN が未設定";
	if (!token?.trim()) throw Error();
	meter.reason = "CLOUDFLARE_ACCOUNT_ID の設定不備";
	if (!/^[a-f0-9]{32}$/.test(accountId ?? "")) throw Error();
	meter.reason = "Cloudflare Analytics への接続失敗";
	const now = Date.now();
	const ago = (days) => new Date(now - days * 86400000).toISOString();
	const response = await fetcher("https://api.cloudflare.com/client/v4/graphql", {
		method: "POST",
		redirect: "error",
		signal: AbortSignal.timeout(10000),
		headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
		body: JSON.stringify({
			query,
			variables: { account: accountId, day: ago(1), month: ago(31), now: ago(0) },
		}),
	});
	if (!response.ok) {
		meter.reason = `Cloudflare Analytics が HTTP ${response.status} を返しました`;
		throw Error();
	}
	meter.reason = "Cloudflare Analytics の応答不備";
	const { data, errors } = await response.json();
	if (errors != null && (!Array.isArray(errors) || errors.length)) {
		meter.reason =
			"Cloudflare GraphQL エラー。Account Analytics → Read と対象アカウントを確認してください";
		throw Error();
	}
	const accounts = data?.viewer?.accounts;
	if (!Array.isArray(accounts) || accounts.length !== 1) throw Error();
	const [{ day, month }] = accounts;
	meter.reason = "共有Gatewayの利用額を取得できません";
	const remaining = Math.min(budget.dayUsd - spend(day), budget.monthUsd - spend(month));
	meter.reason = "共有予算の不足";
	if (!Number.isFinite(remaining) || remaining < reserve + 0.1) throw Error();
}

export const maxCalls = 8;
const standard = { input: 20000, output: 512 };
// Only full synthetic replays need room for the production tool declarations
// and answer cap. They retain the original aggregate cost envelope.
const fullTurn = { input: 32768, output: 2048 };
function checkUsage(model, result, limit, outputLimit, meter) {
	const row = usageRow(model, "evaluation", result, rates(model));
	// Decisions may omit token counts. Charge the full input allowance in that case.
	if (model === DECISION_MODEL && row.estimatedUsd === null) return limit;
	if (row.estimatedUsd === null) throw Error();
	if (row.estimatedUsd > limit || row.output > outputLimit) {
		meter.reason = "評価の推論単価または出力上限の超過";
		throw Error();
	}
	return row.estimatedUsd;
}

function checkInput(body, decision, meter, maxBytes) {
	const bytes = Buffer.byteLength(JSON.stringify(body));
	if (bytes > maxBytes) {
		meter.reason = `評価の入力上限（${decision ? "判定" : "生成"} ${bytes}バイト）`;
		throw Error();
	}
}
function ceiling(model, limits = standard) {
	const prices = rates(model);
	return (limits.input + 1024) * prices.per_token_in + limits.output * prices.per_token_out;
}
function requestLimits(model, requested, body, meter) {
	const decision = requested === DECISION_MODEL;
	meter.reason = "評価モデルの設定不一致";
	if (decision && body.model !== requested) throw Error();
	const limits = model === "scenario" && !decision ? fullTurn : standard;
	if (!decision) body.generationConfig.maxOutputTokens = limits.output;
	checkInput(body, decision, meter, limits.input);
	const bound = ceiling(requested, limits);
	return { decision, limits, bound };
}
export function liveBudget(config, model, fetcher = fetch) {
	if (![DECISION_MODEL, REVIEW_MODEL, "conversation", "scenario"].includes(model)) throw Error();
	// Report the full worst case. Scenarios check accrued usage plus the next model ceiling per call.
	const mixed = model === "conversation" || model === "scenario";
	const limit = model === "scenario" ? 32 : maxCalls;
	const perCall = ceiling(mixed ? REVIEW_MODEL : model);
	let spent = 0;
	const meter = { calls: 0, reserve: perCall * limit, reason: "" };
	function quote(requested, body) {
		if (meter.reason) throw Error();
		meter.reason = "評価の回数上限または対象外のモデル";
		if (
			meter.calls >= limit ||
			![DECISION_MODEL, REVIEW_MODEL].includes(requested) ||
			(!mixed && requested !== model)
		)
			throw Error();
		const { decision, limits, bound } = requestLimits(model, requested, body, meter);
		if (model === "scenario" && spent + bound > meter.reserve) {
			meter.reason = "通し評価1回の予算の不足";
			throw Error();
		}
		return { decision, limits, bound };
	}
	async function infer(requested, body) {
		const { decision, limits, bound } = quote(requested, body);
		await checkBudget(config, meter, fetcher, model === "scenario" ? spent + bound : meter.reserve);
		meter.reason = "Gatewayの制限・通信失敗または使用量異常";
		meter.calls++;
		const result = await requestModel(
			config,
			requested,
			body,
			decision ? 5000 : 30000,
			fetcher,
		).catch((error) => {
			const status = /^Gateway request failed \(([45]\d{2})\)$/.exec(error?.message)?.[1];
			meter.reason = status ? `評価Gateway HTTP ${status}` : "評価Gatewayの通信・応答形式エラー";
			throw Error();
		});
		meter.reason = "評価モデルの使用量を確認できません";
		spent += checkUsage(requested, result, bound, limits.output, meter);
		meter.reason = "";
		return result;
	}
	return { meter, infer };
}
