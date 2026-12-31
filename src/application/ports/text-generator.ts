import type { GenerationInput } from "../conversation/conversation";

export interface TextGenerator {
	generate(input: GenerationInput): Promise<string>;
}

export class IncompleteGenerationError extends Error {}

export class AiUsageLimitError extends Error {
	constructor(readonly status: 402 | 429) {
		super("AI usage limit reached");
		this.name = "AiUsageLimitError";
	}
	get guidance() {
		return this.status === 429
			? "AIサービスでリクエストが制限されました（HTTP 429）。少し待ってから、もう一度お試しください。"
			: "AIサービスから支払いに関するエラーが返りました（HTTP 402）。利用設定の確認が必要です。";
	}
}
