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
export function decision(choice = "new", suggest = false) {
	const no = { noul: 0, confidence: 1 };
	return Response.json({
		answers: {
			directed_to_bot: no,
			should_participate: { noul: suggest ? 1 : 0, confidence: 1 },
			schedule_read: no,
			thread: { choice, confidence: 1 },
		},
	});
}

// Keep scripted tool responses independent of the shared routing call.
export function withDecisions(generate: (input: { endpoint: string }) => unknown) {
	return {
		gateway: () => ({
			run: (input: { endpoint: string }) =>
				input.endpoint === "v1beta/decisions" ? decision() : generate(input),
		}),
	};
}
