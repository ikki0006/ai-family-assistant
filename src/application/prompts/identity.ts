import { assistantConfig } from "./assistant-config";

const { name, aliases, role, tone } = assistantConfig;
export const assistantNames = { name, aliases };
export const identityPrompt = `${role}${tone}あなたの名前と愛称は次の通りです。${JSON.stringify(assistantNames)}`;

const calls = [name, ...aliases].map((value) => value.normalize("NFKC").trim()).filter(Boolean);

export function assistantPrefix(text: string) {
	const input = text.normalize("NFKC").trim();
	return calls.find(
		(call) => input.startsWith(call) && /^(?:$|[、,!?:\s])/u.test(input.slice(call.length)),
	);
}

export function isAssistantCall(text: string) {
	return !!assistantPrefix(text);
}
