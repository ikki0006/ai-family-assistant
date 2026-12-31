import { describe, expect, it } from "vitest";
import { createApp } from "../../src/bootstrap/create-app";
import { createRouter } from "../../src/presentation/router/create-router";

describe("router boundary", () => {
	it("reports only the active Worker version prefix even before LINE setup", async () => {
		const app = createApp({ CF_VERSION_METADATA: { id: "abcd1234-1234-5678-9012-abcdefabcdef" } });
		const response = await app.request("/health");
		expect(response.headers.get("X-Worker-Version")).toBe("abcd1234");
		expect(response.headers.get("Cache-Control")).toBe("no-store");
		expect(await response.json()).toEqual({ status: "ok", service: "ai-family-assistant" });
	});
	it("does not expose exception contents to the caller", async () => {
		const router = createRouter({
			getHealth() {
				throw new Error("private conversation and API credential");
			},
		});
		const response = await router.request("/health");
		expect(response.status).toBe(500);
		expect(await response.json()).toEqual({ error: "internal_error" });
	});
});
