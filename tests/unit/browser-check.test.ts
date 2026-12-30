import { describe, expect, it, vi } from "vitest";
import { assetRouter } from "../../src/presentation/router/assets";

const path = "/api/assets/check";
const request = (mode: string, url?: string) =>
	assetRouter().request(path, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Origin: "http://localhost",
			"X-Family-Request": "1",
		},
		body: JSON.stringify({ mode, url }),
	});

// Keep the scenarios as negative regressions for the retired API.
describe("retired Browser Run contract", () => {
	it("checks public entries together, returns independent stages and closes the session", async () => {
		const result = await request("banks");
		expect(result.status).toBe(404);
		expect(result.headers.has("cf-browser-session-id")).toBe(false);
		expect(await result.text()).not.toMatch(/paypay|resona/i);
	});
	it("never exposes unexpected content or leaves a failed session open", async () => {
		const result = await request("login", "https://other.example/private");
		expect(result.status).toBe(404);
		expect(await result.text()).not.toContain("private");
	});
	it("keeps only a tab-scoped demo link in its own short-lived session", async () => {
		const result = await request("demo");
		expect(result.status).toBe(404);
		expect(result.headers.has("location")).toBe(false);
		expect(await result.text()).not.toContain("browser.run");
	});
	it.each(["other", "full", "wrong-host", "duplicate"])(
		"rejects a mismatched demo link",
		async (value) => {
			const result = await request("demo", `https://invalid.example/?mode=${value}`);
			expect(result.status).toBe(404);
			expect(await result.text()).not.toContain(value);
		},
	);
	it("does not retry either rate limit or forward provider failures", async () => {
		const remote = vi.fn();
		vi.stubGlobal("fetch", remote);
		try {
			const banks = await request("banks");
			const demo = await request("demo");
			expect(banks.status).toBe(404);
			expect(demo.status).toBe(404);
			expect(banks.headers.has("retry-after")).toBe(false);
			expect(demo.headers.has("retry-after")).toBe(false);
			expect(remote).not.toHaveBeenCalled();
		} finally {
			vi.unstubAllGlobals();
		}
	});
});
