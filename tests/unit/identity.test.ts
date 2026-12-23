import { expect, it } from "vitest";
import { assistantConfig } from "../../src/application/prompts/assistant-config";
import { identityPrompt, isAssistantCall } from "../../src/application/prompts/identity";

it("uses the configured role, tone and names for replies", () => {
	for (const value of [
		assistantConfig.role,
		assistantConfig.tone,
		assistantConfig.name,
		...assistantConfig.aliases,
	]) {
		expect(value.trim()).not.toBe("");
		expect(identityPrompt).toContain(value);
	}
});
it("recognizes only direct calls at the beginning of a message", () => {
	for (const name of [assistantConfig.name, ...assistantConfig.aliases]) {
		for (const suffix of ["", "、教えて", "！", " 明日は？", "：こんにちは"])
			expect(isAssistantCall(` ${name}${suffix}`)).toBe(true);
		expect(isAssistantCall(`${name}の話`)).toBe(false);
		expect(isAssistantCall(`これ${name}？`)).toBe(false);
	}
});
