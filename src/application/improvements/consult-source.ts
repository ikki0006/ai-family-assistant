import { validChoices } from "../conversation/reply-choices";
import { SourceReadError, type SourceRepository } from "../ports/source-repository";
import { AiUsageLimitError, type TextGenerator } from "../ports/text-generator";
import { identityPrompt } from "../prompts/identity";
import { sourceConsultationPrompt, sourceSelectionPrompt } from "../prompts/improvements";

export type SourceConsultation =
	| { action: "clarify"; question: string; choices: string[]; resumeImprovement?: true }
	| { action: "improve"; specification: string };

function json(raw: string): unknown {
	return JSON.parse(raw.trim().replace(/^```(?:json)?\s*|\s*```$/g, ""));
}

function selectedPaths(paths: unknown, manifest: string[]): string[] {
	if (
		!Array.isArray(paths) ||
		paths.length < 1 ||
		paths.length > 4 ||
		new Set(paths).size !== paths.length ||
		paths.some((p) => typeof p !== "string" || !manifest.includes(p))
	)
		throw new Error("Invalid source selection");
	return paths;
}

function testedSpecification(value: Record<string, unknown>) {
	const fields = [
		value.specification,
		value.example,
		value.expected,
		value.counterexample,
		value.preserve,
	];
	if (!fields.every((v): v is string => typeof v === "string" && !!v.trim())) return;
	const [spec, example, expected, counter, preserve] = fields.map((v) => v.trim());
	if (!spec || spec.length < 5 || example === counter) return;
	const text = `${spec}\n再現：${example} → ${expected}\n反例：${counter} → ${preserve}`;
	if (text.length <= 1000) return text;
}

function consultation(
	raw: unknown,
	revision: string,
	paths: string[],
	propose: boolean,
): SourceConsultation {
	const value = raw as Record<string, unknown> | null;
	if (propose && value?.action === "cancel")
		return { action: "clarify", question: "今回の改善相談はここで終了します。", choices: [] };
	if (
		value?.action === "clarify" &&
		typeof value.question === "string" &&
		value.question.trim().length > 0 &&
		value.question.length <= 1000
	) {
		return {
			action: "clarify",
			question: value.question,
			...(propose ? { resumeImprovement: true } : {}),
			choices: validChoices(value.choices) ? value.choices : [],
		};
	}
	if (propose && paths.length > 0 && value?.action === "improve") {
		const tested = testedSpecification(value);
		if (!tested)
			return {
				action: "clarify",
				question: "改善案の再現例と反例を確認できなかったため、承認には進めません。",
				choices: [],
			};
		const specification = `${tested}\n\n調査コミット: ${revision}\n参照: ${paths.join(", ")}`;
		if (specification.length <= 1500) return { action: "improve", specification };
	}
	throw new Error("Invalid source consultation");
}

const steps = {
	manifest: "GitHubのソース一覧取得",
	select: "調査対象のAI選択",
	selection: "調査対象の照合",
	read: "GitHubのファイル取得",
	analyze: "AIによる調査",
	result: "調査結果の検証",
};

/** Read-only investigation: it cannot approve or dispatch an improvement. */
export async function consultSource(
	request: string,
	history: string,
	propose: boolean,
	repository: SourceRepository,
	generator: TextGenerator,
): Promise<SourceConsultation> {
	let step: keyof typeof steps = "manifest";
	try {
		const manifest = await repository.manifest();
		step = "select";
		const response = await generator.generate({
			system: sourceSelectionPrompt,
			messages: [
				{
					role: "user",
					content: JSON.stringify({ request, history, propose, paths: manifest.paths }),
				},
			],
		});
		step = "selection";
		const selection = json(response);
		if (propose && !Array.isArray(selection))
			return consultation(selection, manifest.revision, [], true);
		const selected = selectedPaths(selection, manifest.paths);
		step = "read";
		const files = await repository.read(manifest.revision, selected);
		if (
			!files.length ||
			files.length > selected.length ||
			files.some((f, i) => f.path !== selected[i] || !f.content.trim())
		)
			throw new Error("Invalid sources");
		step = "analyze";
		const raw = await generator.generate({
			system: `${identityPrompt}\n${sourceConsultationPrompt}`,
			messages: [
				{
					role: "user",
					content: JSON.stringify({
						request,
						history,
						propose,
						revision: manifest.revision,
						files,
						omitted: selected.slice(files.length),
					}),
				},
			],
		});
		step = "result";
		return consultation(
			json(raw),
			manifest.revision,
			files.map((f) => f.path),
			propose,
		);
	} catch (error) {
		return investigationFailure(error, step, propose);
	}
}
function investigationFailure(
	error: unknown,
	step: keyof typeof steps,
	propose: boolean,
): SourceConsultation {
	const cause =
		error instanceof SourceReadError
			? error.reason
			: error instanceof AiUsageLimitError
				? error.status
				: undefined;
	const advice =
		error instanceof AiUsageLimitError
			? error.guidance
			: cause === "limited"
				? "GitHubの取得回数が制限されています。時間を置いてください。"
				: cause === "size"
					? "読み取れるサイズを超えました。"
					: "少し待ってから再度依頼してください。";
	return {
		action: "clarify",
		question: `${steps[step]}で止まりました。${propose ? "改善案の承認には進んでいません。" : ""}${advice}${propose ? "まとめへの返信なら元の提案をもう一度引用してください。" : ""}（確認コード: source_consult_failed_${step}${cause ? `_${cause}` : ""}）`,
		choices: [],
	};
}
