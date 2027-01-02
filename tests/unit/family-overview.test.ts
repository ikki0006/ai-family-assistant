import { expect, it } from "vitest";
import { familyCollections, familyTasks } from "../../src/application/schedules/family-overview";
import type { FamilyTask } from "../../src/domain/tasks/task";

it("projects upcoming collections in JST with explicit cancellations and regular dates across years", async () => {
	const schedule = await familyCollections(
		{
			load: async () => ({
				validFrom: "2026-12-01",
				validThrough: "2027-01-04",
				rules: [1, 5].map((weekday) => ({ weekday, label: "通常" })),
				overrides: { "2026-12-30": ["臨時"], "2026-12-31": [], "2027-01-05": ["対象外"] },
			}),
		},
		Date.parse("2026-12-29T15:00:00Z"),
	);
	expect(schedule?.today).toBe("2026-12-30");
	expect(schedule?.days).toEqual([
		{ date: "2026-12-30", labels: ["臨時"] },
		{ date: "2026-12-31", labels: [] },
		{ date: "2027-01-01", labels: ["通常"] },
		{ date: "2027-01-04", labels: ["通常"] },
	]);
});
it("keeps overdue tasks per person and previews the next period without writing", async () => {
	const task: FamilyTask = {
		id: "internal",
		title: "片付け",
		schedule: { kind: "daily", at: 0 },
		status: "active",
		notifiedDay: null,
		nextAt: 86400000,
		members: [
			{ speaker: "one", name: "春" },
			{ speaker: "two", name: "夏" },
		],
		occurrences: [
			{ speaker: "one", id: "old", dueAt: 0, doneAt: 1 },
			{ speaker: "two", id: "old2", dueAt: 0, doneAt: null },
		],
	};
	const rows = await familyTasks(
		{ load: async () => ({ version: 0, tasks: [task] }) },
		"group",
		86400000,
	);
	expect(rows[0]?.members).toEqual([
		{ name: "春", pending: 1, dueAt: 86400000 },
		{ name: "夏", pending: 2, dueAt: 0 },
	]);
	expect(task.occurrences).toHaveLength(2);
	expect(task.nextAt).toBe(86400000);
});
