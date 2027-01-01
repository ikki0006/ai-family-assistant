import { expect, it, vi } from "vitest";
import { consultSource } from "../../src/application/improvements/consult-source";
const revision = "a".repeat(40);
const path = "src/application/prompts/reminders.ts";
const repo = () => ({
	manifest: vi.fn(async () => ({ revision, paths: [path] })),
	read: vi.fn(async () => [{ path, content: "reference source" }]),
});
const generator = (...outputs: unknown[]) => ({
	generate: vi.fn(async () => JSON.stringify(outputs.shift())),
});
it("selects only supplied paths, pins the revision and asks about missing requirements", async () => {
	const repository = repo();
	const ai = generator([path], {
		action: "clarify",
		question: "削除に失敗したら登録も止めますか？",
		choices: ["止める", "登録は進める"],
	});
	const result = await consultSource("一度に操作したい", "直近の相談", true, repository, ai);
	expect(result.action).toBe("clarify");
	expect(repository.read).toHaveBeenCalledWith(revision, [path]);
	expect(ai.generate.mock.calls).toHaveLength(2);
});
it("includes source evidence in proposals and cannot propose from read-only inspection", async () => {
	const proposed = {
		action: "improve",
		specification: "削除に失敗したら登録を止める",
		example: "削除失敗",
		expected: "登録を止める",
		counterexample: "削除成功",
		preserve: "登録する",
	};
	expect(
		await consultSource("改善して", "", true, repo(), generator([path], proposed)),
	).toMatchObject({ action: "improve", specification: expect.stringContaining(revision) });
	expect(
		await consultSource("実装を教えて", "", false, repo(), generator([path], proposed)),
	).toMatchObject({
		action: "clarify",
		question: expect.stringContaining("source_consult_failed"),
	});
});
it("holds an incomplete specification after successful source inspection", async () => {
	const spec = {
		action: "improve",
		specification: "通知を短くまとめる",
		example: "単発",
		expected: "一文",
	};
	expect(await consultSource("改善して", "", true, repo(), generator([path], spec))).toMatchObject({
		action: "clarify",
		question: expect.stringContaining("反例"),
	});
});
it.each([[".dev.vars"], [path, path], [], ["https://other.example/code"]])(
	"rejects unauthorized selection %j",
	async (...paths) => {
		const repository = repo();
		await consultSource("調べて", "", true, repository, generator(paths));
		expect(repository.read).not.toHaveBeenCalled();
	},
);
it("fails closed on repository failure and malformed LLM output", async () => {
	const repository = repo();
	repository.manifest.mockRejectedValueOnce(new Error("private details"));
	const result = await consultSource("調べて", "", true, repository, generator());
	expect(JSON.stringify(result)).not.toContain("private details");
	expect(result.action).toBe("clarify");
});

it("asks before selecting source when the target is missing, and never accepts an early proposal", async () => {
	const repository = repo();
	const question = { action: "clarify", question: "どの画面ですか？" };
	expect(
		await consultSource("表示を変えたい", "", true, repository, generator(question)),
	).toMatchObject({ ...question, resumeImprovement: true });
	const early = { action: "improve", specification: "調査前の仮の提案" };
	const rejected = await consultSource("変更して", "", true, repository, generator(early));
	expect(rejected).toMatchObject({
		action: "clarify",
		question: expect.stringContaining("source_consult_failed"),
	});
	expect(rejected).not.toHaveProperty("resumeImprovement");
	expect(repository.read).not.toHaveBeenCalled();
	expect(
		await consultSource("調べて", "", false, repository, generator([path], question)),
	).not.toHaveProperty("resumeImprovement");
});
it("limits citations to sources actually read and identifies the failure stage without leaking data", async () => {
	const repository = repo();
	repository.manifest.mockResolvedValue({ revision, paths: [path, "README.md"] });
	const result = await consultSource(
		"調査",
		"",
		true,
		repository,
		generator([path, "README.md"], {
			action: "improve",
			specification: "通知を短くまとめる",
			example: "朝",
			expected: "一文",
			counterexample: "夜",
			preserve: "通常",
		}),
	);
	expect(result).toMatchObject({ action: "improve", specification: expect.stringContaining(path) });
	expect(JSON.stringify(result)).not.toContain("README.md");
	repository.read.mockRejectedValueOnce(new Error("sensitive"));
	const failure = await consultSource("調査", "", true, repository, generator([path]));
	expect(failure).toMatchObject({
		action: "clarify",
		question: expect.stringContaining("source_consult_failed_read"),
	});
	expect(JSON.stringify(failure)).not.toContain("sensitive");
});
