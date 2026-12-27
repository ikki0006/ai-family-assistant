import { expect, it, vi } from "vitest";
import { deliverBriefings } from "../../src/application/proactive/deliver";
import { defaults, quiet, slots } from "../../src/domain/proactive/schedule";
const morning = Date.parse("2030-03-01T08:00:00+09:00");
it("uses JST and a bounded catch-up window with stable day keys", () => {
	const p = { ...defaults, morningAt: "07:58" };
	expect(slots(p, morning)[0]?.key).toBe("2030-03-01/morning");
	expect(slots(defaults, morning + 5 * 60000)).toEqual(slots(p, morning));
	expect(slots(p, morning + 10 * 60000)).toEqual([]);
	expect(quiet(p, morning - 1)).toBe(true);
	expect(quiet(p, morning)).toBe(false);
	expect(quiet({ ...p, quietFrom: "10:00", quietTo: "12:00" }, morning + 3 * 3600000)).toBe(true);
	expect(slots({ ...defaults, level: "quiet" }, morning + 3600000)).toEqual([]);
});
it("rejects stale configuration, invalidated sources and late deliveries before reserving", async () => {
	const send = vi.fn();
	const settings = { load: vi.fn().mockResolvedValue(defaults), save: vi.fn() };
	const log = { available: () => true, reserve: vi.fn(() => true), sent: vi.fn(), skip: vi.fn() };
	const run = (valid = true, now = morning) =>
		deliverBriefings(
			morning,
			settings,
			log,
			(fn) => fn(),
			async () => ({ current: async () => valid, send }),
			() => now,
		);
	settings.load.mockResolvedValueOnce(defaults).mockResolvedValueOnce({ ...defaults, version: 1 });
	await run();
	await run(false);
	await run(true, morning + 600000);
	expect(log.reserve).not.toHaveBeenCalled();
	await run();
	expect(send).toHaveBeenCalledWith("2030-03-01/morning");
	expect(log.sent).toHaveBeenCalledOnce();
});
it("never extends the deadline by retrying a later tick", async () => {
	const prepare = vi.fn(async () => ({ current: async () => true, send: vi.fn() }));
	const log = { available: () => true, reserve: vi.fn(() => true), sent: vi.fn(), skip: vi.fn() };
	await deliverBriefings(
		morning + 300000,
		{ load: async () => defaults, save: vi.fn() },
		log,
		(fn) => fn(),
		prepare,
		() => morning + 600000,
	);
	expect(log.reserve).not.toHaveBeenCalled();
});
