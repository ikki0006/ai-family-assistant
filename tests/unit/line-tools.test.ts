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
