export function validChoices(value: unknown): value is string[] {
	return (
		Array.isArray(value) &&
		value.length <= 4 &&
		value.every((v) => typeof v === "string" && v.trim().length > 0 && v.length <= 20) &&
		new Set(value).size === value.length
	);
}
function plainText(text: string) {
	return text
		.replace(/\*\*([^*\n]+)\*\*/g, "$1")
		.replace(/^#{1,6}[ \t]+/gm, "")
		.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s()]+)\)/g, "$1\n$2\n")
		.trim();
}

// When the model repeats the introduction but rewrites the question,
// keep the version paired with the buttons.
function distinctText(extra: string, body: string) {
	const intro = body.split(/\n\s*\n/, 1)[0];
	if (
		intro &&
		intro !== body &&
		extra.startsWith(intro) &&
		/[？?]$/.test(extra) &&
		/[？?]$/.test(body)
	)
		return "";
	return extra;
}

function mergeText(left: string, right: string) {
	if (left.endsWith(right)) return left;
	if (right.startsWith(left)) return right;
	return `${left}\n${right}`;
}

export interface ConversationReply {
	sourceLinks?: string;
	text: string;
	choices: string[];
	question?: boolean;
}

function envelope(raw: string) {
	const value = raw.trim();
	const block =
		/(?:^|\n)[ \t]*(?:\x60{3}(?:json)?\s*)?(\{\s*"(?:text|choices|question|missing|source)"[\s\S]*?\})[ \t]*(?:\s*\x60{3})?(?=\r?\n|$)/i.exec(
			value,
		);
	return { value, block };
}
export function replyReference(raw: string) {
	const { value, block } = envelope(raw);
	try {
		const body = JSON.parse(block?.[1] ?? value);
		if (typeof body?.text !== "string") return;
		if (typeof body.missing === "string")
			return {
				name: body.missing,
				missing: true,
				args:
					body.args && typeof body.args === "object" && !Array.isArray(body.args)
						? (body.args as Record<string, unknown>)
						: undefined,
			};
		if (typeof body.source === "string") return { name: body.source, missing: false };
	} catch {
		return;
	}
}
export function parseReplyChoices(raw: string): ConversationReply {
	const { value, block } = envelope(raw);
	try {
		const v = JSON.parse(block?.[1] ?? value);
		const prefix = plainText(value.slice(0, block?.index ?? 0));
		const suffix = block ? plainText(value.slice(block.index + block[0].length)) : "";
		const body = typeof v?.text === "string" ? plainText(v.text) : "";
		if (body || (Array.isArray(v?.choices) && (prefix || suffix))) {
			return {
				text: mergeText(mergeText(distinctText(prefix, body), body), distinctText(suffix, body)),
				...(typeof v.question === "boolean" ? { question: v.question } : {}),
				choices: validChoices(v.choices) ? v.choices : [],
			};
		}
	} catch {}
	// A truncated choices envelope must never become visible as a button payload.
	const incomplete =
		/(?:^|\n)[ \t]*(?:\x60{3}(?:json)?\s*)?\{\s*(?:"text"[\s\S]*?)?"(?:choices|question)"\s*:/i.exec(
			value,
		);
	if (incomplete)
		return {
			text:
				plainText(value.slice(0, incomplete.index)) ||
				"選択肢を表示できませんでした。もう一度お願いします。",
			choices: [],
		};
	return { text: plainText(raw), choices: [] };
}
