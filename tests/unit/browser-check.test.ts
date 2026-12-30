import { expect, it, vi } from "vitest";
import { browserCheck } from "../../src/infrastructure/browser-run/browser-check";
import { demo, publicEntries } from "../../src/infrastructure/browser-run/checks";

function setup(result: unknown, status = 200, allowed = true) {
	const script = vi.fn(async () =>
		Response.json(
			{ success: true, result },
			{ status, headers: { "cf-browser-session-id": "fixture" } },
		),
	);
	const closeSession = vi.fn(async () => ({ status: "closed" as const }));
	const run = browserCheck({ script, closeSession }, { limit: async () => ({ success: allowed }) });
	return { script, closeSession, run };
}
it("checks public entries together, returns independent stages and closes the session", async () => {
	const stages = { paypay: "login", resona: "unavailable" };
	const { run, script, closeSession } = setup(stages);
	expect(await run("banks")).toEqual({ type: "banks", ...stages });
	expect(script).toHaveBeenCalledWith(
		publicEntries,
		expect.objectContaining({ recording: false, keepAlive: 10000 }),
	);
	expect(closeSession).toHaveBeenCalledWith("fixture");
});
it("never exposes unexpected content or leaves a failed session open", async () => {
	const { run, closeSession } = setup({ paypay: "login", resona: "homepage", url: "private" });
	expect(await run("banks")).toEqual({ type: "failed" });
	expect(closeSession).toHaveBeenCalledWith("fixture");
});
const url =
	"https://live.browser.run/ui/view?mode=tab&wss=live.browser.run/api/devtools/browser/fixture/page/abc?jwt=example";
it("keeps only a tab-scoped demo link in its own short-lived session", async () => {
	const { run, script, closeSession } = setup({ url });
	expect(await run("demo")).toEqual({ type: "demo", url });
	expect(script).toHaveBeenCalledWith(
		demo,
		expect.objectContaining({ recording: false, keepAlive: 60000 }),
	);
	expect(closeSession).not.toHaveBeenCalled();
});
it.each([
	url.replace("fixture", "other"),
	url.replace("tab", "full"),
	url.replace("live.browser.run", "example.test"),
	`${url}&mode=tab`,
])("rejects a mismatched demo link", async (link) => {
	const { run, closeSession } = setup({ url: link });
	expect(await run("demo")).toEqual({ type: "failed" });
	expect(closeSession).toHaveBeenCalledWith("fixture");
});
it("does not retry either rate limit or forward provider failures", async () => {
	const blocked = setup(null, 200, false);
	expect(await blocked.run("banks")).toEqual({ type: "limited" });
	expect(blocked.script).not.toHaveBeenCalled();
	const provider = setup(null, 429);
	expect(await provider.run("demo")).toEqual({ type: "limited" });
	expect(provider.script).toHaveBeenCalledTimes(1);
	const unavailable = setup(null);
	unavailable.script.mockRejectedValueOnce(Error("private"));
	expect(await unavailable.run("banks")).toEqual({ type: "failed" });
});
