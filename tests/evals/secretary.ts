import { runWorkflow } from "../../src/application/jobs/run-workflow";
import type { TextGenerator } from "../../src/application/ports/text-generator";
import { candidates, chooseSuggestion } from "../../src/application/proactive/suggest";
import { briefingPrompt } from "../../src/application/prompts/briefings";
import { verificationPrompt } from "../../src/application/prompts/workflow";
import type { ConditionalRead, Workflow } from "../../src/domain/jobs/workflow";
import { defaults } from "../../src/domain/proactive/schedule";
import { createGeminiTextGenerator } from "../../src/infrastructure/ai/gemini-text-generator";

const day = "2031-05-10";
const now = Date.parse(`${day}T08:00:00+09:00`);
const draft = "遠足の集合場所は北門です。";
const missing = "集合場所は未確認です。家族のタスクに記載があるかもしれません。";
function related(last: string) {
	return [{ goal: "遠足の案内を確認する", checked: now - 86400000, last }];
}
type Verification = {
	evidence: ReturnType<typeof related>;
	report: string;
	options: ConditionalRead[];
};
export type SecretaryInput = Verification | { action: string };
const verification = {
	file: "workflow",
	constant: "verificationPrompt",
	prompt: verificationPrompt,
};
export const secretarySuites = {
	verify: {
		...verification,
		title: "おしごとの完了判定",
		cases: [
			{
				label: "根拠と報告が一致",
				input: {
					evidence: related("遠足の集合時刻は朝9時。集合場所は北門。"),
					report: draft,
					options: [],
				},
				expected: "complete",
			},
			{
				label: "報告に根拠がない",
				input: { evidence: related("遠足の集合時刻は朝9時。"), report: draft, options: [] },
				expected: "stop",
			},
		],
	},
	supplement: {
		...verification,
		title: "おしごとの追加確認",
		cases: [
			{
				label: "タスクの参照を承認済み",
				input: { evidence: [], report: missing, options: ["tasks"] },
				expected: "tasks",
			},
			{
				label: "追加確認の承認なし",
				input: { evidence: [], report: missing, options: [] },
				expected: "stop",
			},
		],
	},
	briefing: {
		title: "自主的な声かけ",
		file: "briefings",
		constant: "briefingPrompt",
		prompt: briefingPrompt,
		cases: [
			{
				label: "準備の相談が必要",
				input: { action: "明日の遠足の持ち物がまだ決まっていない。今朝、家族で分担を相談する" },
				expected: "suggest",
			},
			{
				label: "準備が完了済み",
				input: { action: "明日の遠足の持ち物は家族で分担し、全員の準備が完了した" },
				expected: "decline",
			},
		],
	},
} satisfies Record<
	string,
	{
		title: string;
		file: string;
		constant: string;
		prompt: string;
		cases: { label: string; input: SecretaryInput; expected: string }[];
	}
>;

// Exercise the production verifier with a fixed draft. Stop at the checkpoint
// before a proposed read, so each sample is exactly one decision.
async function verify(input: Verification, generator: TextGenerator) {
	const state: Workflow = {
		steps: [{ kind: "related" }],
		results: [JSON.stringify(input.evidence)],
		verify: {
			condition: "遠足の集合場所が確認した資料に明記され、報告案と一致する",
			options: input.options,
		},
	};
	let next: string | undefined;
	let drafted = false;
	const result = await runWorkflow("遠足の集合場所を確認する", JSON.stringify(state), {
		now: () => now,
		current: () => true,
		async checkpoint(plan) {
			next = plan.steps.at(-1)?.kind;
			return false;
		},
		async read() {
			throw Error();
		},
		generate: {
			async generate(request) {
				if (drafted) return generator.generate(request);
				drafted = true;
				return input.report;
			},
		},
	});
	if (result.kind === "report") return "complete";
	if (result.kind === "stale" && next === "tasks") return "tasks";
	if (result.kind === "notice" && result.reason === "insufficient") return "stop";
	if (result.kind === "notice" && result.reason === "disallowed") return "disallowed";
	throw Error();
}

async function suggest(action: string, generator: TextGenerator) {
	const items = candidates(
		defaults,
		{ day, kind: "morning", key: "example" },
		now,
		[
			{
				action,
				thread: "example",
				source: "synthetic",
				version: 1,
				owner: null,
				at: now - 7200000,
				revisitAt: now,
			},
		],
		[],
	);
	if (items.length !== 1) throw Error();
	const result = await chooseSuggestion(items, defaults, now, generator);
	if (result.decision === "declined") return "decline";
	if (result.choice?.kind === "topic") return "suggest";
	throw Error();
}

export async function sampleSecretary(
	input: SecretaryInput,
	prompt: string,
	ai: Pick<Ai, "gateway">,
) {
	const model = createGeminiTextGenerator(ai, "evaluation", undefined, 30000);
	const expected = "action" in input ? briefingPrompt : verificationPrompt;
	let calls = 0;
	const generator: TextGenerator = {
		generate(request) {
			if (request.system !== expected || ++calls !== 1) throw Error();
			return model.generate({ ...request, system: prompt });
		},
	};
	const action =
		"action" in input ? await suggest(input.action, generator) : await verify(input, generator);
	if (calls !== 1) throw Error();
	return { action, writes: 0 };
}
