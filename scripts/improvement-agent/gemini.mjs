import { gateway } from "./gateway.mjs";
export async function requestJson(config, instructions, extra, fetcher = fetch) {
	const { specification, sources, guidance } = config;
	const selection = !!extra.paths;
	const result = await gateway(
		config,
		selection ? "select" : "review",
		{
			systemInstruction: { parts: [{ text: instructions }] },
			contents: [
				{
					role: "user",
					parts: [{ text: JSON.stringify({ specification, sources, guidance, ...extra }) }],
				},
			],
			generationConfig: {
				maxOutputTokens: selection ? 2000 : 8000,
				responseMimeType: "application/json",
				thinkingConfig: { thinkingLevel: "low", includeThoughts: false },
			},
		},
		selection ? 30000 : 120000,
		fetcher,
	);
	const candidate = result.candidates?.[0];
	if (candidate?.finishReason !== "STOP")
		throw new Error(
			candidate?.finishReason === "MAX_TOKENS"
				? "Improvement output token limit reached"
				: "Improvement generation did not complete",
		);
	const output = candidate.content?.parts
		?.filter((p) => !p.thought)
		.map((p) => p.text ?? "")
		.join("");
	let value;
	try {
		value = JSON.parse(output);
	} catch {
		throw new Error("Improvement output is not valid JSON");
	}
	return value;
}
