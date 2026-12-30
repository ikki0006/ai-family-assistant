// Keep existing text clients working while giving agents an explicit outcome.
export function result(
	body: {
		data?: unknown;
		text?: string;
		code?: string;
		bank_verified?: false;
		counts?: Record<string, number>;
	},
	status: "success" | "partial" | "error" = "success",
	text?: string,
) {
	const structuredContent = { ...body, status, ok: status === "success" };
	return {
		isError: status === "error",
		structuredContent,
		content: [
			{ type: "text" as const, text: text ?? body.text ?? JSON.stringify(structuredContent) },
		],
	};
}

export function failure(code: string, text: string) {
	return result({ code, text }, "error");
}

export function jsonResult(data: unknown) {
	return result({ data }, "success", JSON.stringify(data));
}
