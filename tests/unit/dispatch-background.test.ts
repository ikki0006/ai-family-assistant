import { expect, it, vi } from "vitest";
import type { Bindings } from "../../src/bootstrap/create-app";
import { dispatchBackground } from "../../src/bootstrap/dispatch-background";
vi.mock("../../src/bootstrap/collection-check", () => ({ checkCollection: async () => {} }));
it("waits for the hourly review before reporting another job's failure", async () => {
	const order: string[] = [];
	const agent = {
		scheduleMemory: async () => {
			await new Promise((resolve) => setTimeout(resolve, 0));
			order.push("review");
		},
		scheduleResearch: async () => {
			throw new Error("queue");
		},
	};
	const env = {
		LINE_ALLOWED_GROUP_ID: "g",
		DB: {},
		JOBS_QUEUE: {},
		CONVERSATIONS: { idFromName: () => 1, get: () => agent },
	} as unknown as Bindings;
	await expect(dispatchBackground(0, env).finally(() => order.push("finished"))).rejects.toThrow(
		"queue",
	);
	expect(order).toEqual(["review", "finished"]);
});
