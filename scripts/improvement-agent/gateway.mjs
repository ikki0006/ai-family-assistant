export const EDIT_MODEL = "gpt-6.3-astra";
export const REVIEW_MODEL = "gemini-3.8-flash";

export function rates(model, now = Date.now()) {
	const [input, output, read, write] =
		model === EDIT_MODEL
			? [8, 40, 0.4, 10]
			: now < Date.UTC(2027, 0, 1)
				? [0.75, 3.75, 0.075, 0.75]
				: [1.5, 7.5, 0.15, 1.5];
	return {
		per_token_in: input / 1e6,
		per_token_out: output / 1e6,
		per_cache_read_token: read / 1e6,
		per_cache_write_token: write / 1e6,
	};
}

export function usageRow(model, phase, result, prices) {
	const openai = model === EDIT_MODEL;
	const u = openai ? result?.usage : result?.usageMetadata;
	const input = openai ? u?.input_tokens : u?.promptTokenCount;
	const output = openai ? u?.output_tokens : u?.candidatesTokenCount;
	const thought = openai ? 0 : (u?.thoughtsTokenCount ?? 0);
	const cached =
		(openai ? u?.input_tokens_details?.cached_tokens : u?.cachedContentTokenCount) ?? 0;
	const written = openai ? (u?.input_tokens_details?.cache_write_tokens ?? 0) : 0;
	if (
		![input, output, thought, cached, written].every((n) => Number.isSafeInteger(n) && n >= 0) ||
		cached + written > input
	)
		return { model, phase, estimatedUsd: null };
	const cost =
		(input - cached - written) * prices.per_token_in +
		cached * prices.per_cache_read_token +
		written * prices.per_cache_write_token +
		(output + thought) * prices.per_token_out;
	return {
		model,
		phase,
		input,
		cached,
		written,
		output: output + thought,
		estimatedUsd: Number(cost.toFixed(9)),
	};
}

export async function gateway(config, phase, body, timeout, fetcher) {
	const { accountId, gatewayId, token, specification } = config;
	if (
		!/^[a-f0-9]{32}$/.test(accountId ?? "") ||
		gatewayId !== "ai-family-assistant-improvements" ||
		!token?.trim()
	)
		throw new Error("Invalid improvement Gateway configuration");
	if (typeof specification !== "string" || !specification.trim() || specification.length > 2000)
		throw new Error("Invalid improvement input");
	const edit = phase === "generate" || phase === "repair";
	const model = edit ? EDIT_MODEL : REVIEW_MODEL;
	const endpoint = edit
		? "openai/responses"
		: `google-ai-studio/v1beta/models/${model}:generateContent`;
	const prices = rates(model);
	let response;
	try {
		response = await fetcher(
			`https://gateway.ai.cloudflare.com/v1/${accountId}/${gatewayId}/${endpoint}`,
			{
				method: "POST",
				redirect: "error",
				signal: AbortSignal.timeout(timeout),
				headers: {
					"Content-Type": "application/json",
					"cf-aig-authorization": `Bearer ${token}`,
					"cf-aig-byok-alias": "default",
					"cf-aig-skip-cache": "true",
					"cf-aig-collect-log": "false",
					"cf-aig-custom-cost": JSON.stringify(prices),
				},
				body: JSON.stringify(body),
			},
		);
	} catch {
		throw new Error(`Improvement ${phase} transport failed or timed out`);
	}
	if (!response.ok)
		throw new Error(`Improvement ${phase} Gateway request failed (${response.status})`);
	const result = await response.json().catch(() => {
		throw new Error("Improvement response is not JSON");
	});
	config.recordUsage?.(usageRow(model, phase, result, prices));
	return result;
}
