import { expect, it } from "vitest";
import { lineCommands, parseLineCommand } from "../../src/presentation/tools/line-input";

it("keeps identity and idempotency outside Gemini arguments", () => {
	const args = { title: "資料を整理する", kind: "once", at: "2030-01-01T10:00:00+09:00" };
	const name = "create_reminder";
	expect(parseLineCommand({ name, args }, "event-01")).toMatchObject({
		command: { key: "event-01" },
	});
	for (const field of ["actor", "group", "owner", "key"]) {
		expect(() =>
			parseLineCommand({ name, args: { ...args, [field]: "override" } }, "event-01"),
		).toThrow();
	}
});

it("limits search to configured turns and excludes approval from model tools", () => {
	expect(lineCommands(false).map((t) => t.name)).not.toContain("search_web");
	expect(lineCommands(true).map((t) => t.name)).toContain("search_web");
	expect(() => parseLineCommand({ name: "approve_improvement", args: {} }, "event-01")).toThrow();
});
it("declares and validates the same public lookup with a local availability window", () => {
	const name = "search_web";
	expect(lineCommands(true).find((t) => t.name === name)?.parametersJsonSchema).toMatchObject({
		additionalProperties: false,
		properties: {
			subject: { minLength: 2, maxLength: 45 },
			availability: {
				required: ["start", "days"],
				properties: { start: { pattern: expect.any(String) }, days: { minimum: 1, maximum: 31 } },
			},
		},
	});
	const args = { subject: "市民会館", availability: { start: "2031-06-07", days: 2 } };
	expect(parseLineCommand({ name, args }, "e")).toEqual({ kind: name, ...args });
	for (const bad of [
		{ ...args, forecastArea: true },
		{ ...args, query: "private" },
		{ ...args, availability: { start: "today", days: 2 } },
	]) {
		expect(() => parseLineCommand({ name, args: bad }, "e")).toThrow();
	}
});
