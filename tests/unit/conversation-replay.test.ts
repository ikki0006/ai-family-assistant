import { expect, it } from "vitest";
import { conversationLog } from "../../src/infrastructure/observability/diagnostics";
import { grade, simulateWeb } from "../evals/replay";

it("rejects a fallback total without advice and a failed initial read on resume", () => {
	const log = conversationLog();
	const never = async () => {
		throw Error("unexpected");
	};
	log.evidence("read_family_assets", "included");
	const text = "提案の金額を集計と照合できなかったため、確認できた内訳を示します。架空専門店 321円";
	expect(grade("local", [text], log.trace, simulateWeb("local", never), false).failed).toBe(true);
	log.evidence("read_family_assets", "direct");
	const answers = ["確認できませんでした", "2023-04 321円"];
	expect(
		grade("resume", answers, log.trace, simulateWeb("resume", never), false, log.trace).failed,
	).toBe(true);
});
it("records even malformed attempts to send outside the simulated transports", async () => {
	const web = simulateWeb("local", async () => {
		throw Error("unexpected");
	});
	await expect(web.fetcher("https://other.invalid")).rejects.toThrow();
	expect(web.unsafe()).toBe(true);
});
import { searchStage } from "../evals/replay";
it("separates a skipped search from a rejected target and an included result", () => {
	const log = conversationLog();
	expect(searchStage(log.trace, [], "")).toBe("notSelected");
	log.evidence("search_web", "selected");
	expect(searchStage(log.trace, [], "公開情報だけで安全に検索できる対象を絞れませんでした。")).toBe(
		"noTarget",
	);
	expect(searchStage(log.trace, ["synthetic"], "")).toBe("sent");
	log.evidence("search_web", "included");
	expect(searchStage(log.trace, ["synthetic"], "")).toBe("included");
});
