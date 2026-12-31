export type Step = {
	index: number;
	input: string;
	mention: boolean;
} & (
	| { kind: "message"; speaker: "葵" | "蓮" }
	| { kind: "操作" | "時刻" | "更新" | "障害" | "再送"; speaker?: never }
);
export type Scenario = { id: string; priority: boolean; steps: Step[] };

function step(index: number, actor: string, input: string): Step {
	const speaker = actor.replace(/＋$/, "");
	if (speaker === "葵" || speaker === "蓮")
		return { index, input, kind: "message", speaker, mention: actor.endsWith("＋") };
	if (
		actor === "操作" ||
		actor === "時刻" ||
		actor === "更新" ||
		actor === "障害" ||
		actor === "再送"
	)
		return { index, input, kind: actor, mention: false };
	throw Error("Unknown scenario actor");
}

// The fixture, evaluator and prompt must remain separate. Never expose the expected-result
// column, the setup narrative or the entire sequence to a turn's model input.
export function parseScenarios(markdown: string): Record<string, Scenario> {
	const cases: Record<string, Scenario> = {};
	let current: Scenario | undefined;
	for (const line of markdown.split(/\r?\n/)) {
		const id = line.match(/^### (SK\d\d)　/)?.[1];
		if (id) {
			if (cases[id]) throw Error(`Duplicate scenario ${id}`);
			current = { id, priority: line.endsWith("（重点）"), steps: [] };
			cases[id] = current;
		}
		if (!current || !line.startsWith("|") || /^\| (?:話者・操作|---) \|/.test(line)) continue;
		const fields = line.split("|").map((cell) => cell.trim());
		const [, actor, input, expected] = fields;
		if (fields.length !== 5 || !actor || !input || !expected)
			throw Error(`Bad row in ${current.id}`);
		current.steps.push(step(current.steps.length, actor, input));
	}
	if (Object.keys(cases).length === 0 || Object.values(cases).some((c) => !c.steps.length))
		throw Error("Missing scenario table");
	return cases;
}
