function completion(part: unknown) {
	return Response.json({
		candidates: [{ finishReason: "STOP", content: { role: "model", parts: [part] } }],
	});
}
export function toolCall(name: string, args: Record<string, unknown> = {}) {
	return completion({ functionCall: { name, args } });
}
export function modelText(text: string) {
	return completion({ text });
}
export function decision(
	choice = "new",
	suggest = false,
	relation = "independent",
	improvement = false,
	intent?: string,
) {
	const no = { noul: 0, confidence: 1 };
	return Response.json({
		answers: {
			external: { choice: "normal", confidence: 1 },
			directed_to_bot: intent ? { noul: 1, confidence: 1 } : no,
			...(intent ? { intent: { choice: intent, confidence: 1 } } : {}),
			improvement_request: { noul: Number(improvement), confidence: 1 },
			relation: { choice: relation, confidence: 1 },
			should_participate: { noul: suggest ? 1 : 0, confidence: 1 },
			schedule_read: no,
			thread: { choice, confidence: 1 },
		},
	});
}

// Keep scripted tool responses independent of the shared routing call.
export function withDecisions(
	generate: (input: { endpoint: string }) => unknown,
	relations: string[] = [],
	intents: string[] = [],
) {
	return {
		gateway: () => ({
			run: (input: { endpoint: string; query: { questions?: { relation?: unknown } } }) =>
				input.endpoint === "v1beta/decisions"
					? decision(
							"new",
							false,
							input.query.questions?.relation ? relations.shift() : undefined,
							false,
							intents.shift(),
						)
					: generate(input),
		}),
	};
}
