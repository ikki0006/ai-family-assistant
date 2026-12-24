export function validChoices(value: unknown): value is string[] {
	return (
		Array.isArray(value) &&
		value.length <= 4 &&
		value.every((v) => typeof v === "string" && v.trim().length > 0 && v.length <= 20) &&
		new Set(value).size === value.length
	);
}
function plainText(text: string) {
	return text.replace(/\*\*([^*\n]+)\*\*/g, "$1").replace(/^#{1,6}[ \t]+/gm, "");
}

export function parseReplyChoices(raw: string): { text: string; choices: string[] } {
	const value = raw.trim();
	const block =
		/(?:^|\n)\s*(?:\x60{3}(?:json)?\s*)?(\{\s*"(?:text|choices)"[\s\S]*\})\s*(?:\x60{3})?$/i.exec(
			value,
		);
	try {
		const v = JSON.parse(block?.[1] ?? value);
		if (typeof v?.text === "string" && v.text.trim()) {
			const prefix = plainText(value.slice(0, block?.index ?? 0).trim());
			const body = plainText(v.text.trim());
			const text =
				prefix && !body.startsWith(prefix) && !prefix.endsWith(body)
					? `${prefix}\n${body}`
					: prefix.endsWith(body)
						? prefix
						: body;
			return { text, choices: validChoices(v.choices) ? v.choices : [] };
		}
	} catch {}
	return { text: plainText(raw), choices: [] };
}
