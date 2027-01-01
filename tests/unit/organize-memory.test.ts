import { expect, it } from "vitest";
import { buildContext, contextSize } from "../../src/application/conversation/build-context";
import type { MemoryBatch } from "../../src/application/conversation/conversation";
import {
	memoryCommand,
	memoryInventory,
	scheduleInventory,
} from "../../src/application/memory/memory-commands";
import { organizeMemory } from "../../src/application/memory/organize-memory";
const now = Date.parse("2026-10-04T03:00:00Z");
const batch: MemoryBatch = {
	day: "2026-10-04",
	epoch: 0,
	revision: 0,
	previousSummary: "",
	messages: [
		{
			id: "u1",
			role: "user",
			text: "いつも夕食は19時です",
			speaker: "person-a",
			occurredAt: now,
			day: "2026-10-04",
		},
		{
			id: "a1",
			role: "assistant",
			text: "推測",
			speaker: "assistant",
			occurredAt: now + 1,
			day: "2026-10-04",
		},
	],
};
const update = {
	subject: "person-a",
	key: "dinner-time",
	text: "普段の夕食は19時",
	sourceIds: ["u1"],
	expiresAt: null,
};
function generator(updates: unknown[], retire: unknown[] = []) {
	return {
		generate: async () =>
			JSON.stringify({ summary: "夕食の時刻について話した。", updates, retire }),
	};
}
it("extracts grounded facts and rejects bot-only, invented or mismatched sources", async () => {
	expect((await organizeMemory(batch, [], generator([update]), now)).updates).toEqual([update]);
	for (const invalid of [
		{ ...update, sourceIds: ["a1"] },
		{ ...update, sourceIds: ["missing"] },
		{ ...update, subject: "other-person" },
		{ ...update, expiresAt: now - 1 },
	])
		await expect(organizeMemory(batch, [], generator([invalid]), now)).rejects.toThrow();
	await expect(
		organizeMemory(batch, [], generator([], [{ id: "missing", sourceIds: ["u1"] }]), now),
	).rejects.toThrow();
});
it("handles inventory and explicit memory commands without model interpretation", () => {
	for (const text of ["何を覚えてる？", "今の予定は？", "予定一覧", "スケジュール一覧"])
		expect(memoryCommand(text)).toBeNull();
	expect(memoryCommand("記憶一覧")).toEqual({ type: "list", page: 1 });
	expect(memoryCommand("覚えて: 猫が好き")).toEqual({ type: "remember", text: "猫が好き" });
	expect(memoryCommand("予定一覧 2")).toEqual({ type: "schedules", page: 2 });
	expect(memoryInventory([], 1)).toContain("長期記憶：0件");
	const text = scheduleInventory(
		[
			{
				id: "r",
				group_id: "g",
				title: "架空の通知",
				kind: "daily",
				anchor_at: now,
				next_at: now,
				status: "paused",
				version: 1,
				last_event: "e",
			},
		],
		{
			validFrom: "2026-01-01",
			validThrough: "2026-12-31",
			rules: [{ label: "資源", weekday: 1 }],
			overrides: { "2026-10-05": [] },
		},
		1,
		now,
	);
	expect(text).toContain("停止中");
	expect(text).toContain("有効な夜のまとめで翌日分、朝のまとめで当日分");
	expect(text).toContain("月曜日");
	expect(text).toContain("収集なし");
});
it("keeps long-term facts inside the bounded answer context", () => {
	const context = buildContext(
		{ epoch: 0, revision: 0, messages: batch.messages },
		now,
		JSON.stringify({ facts: [update.text] }),
	);
	expect(JSON.stringify(context)).toContain(update.text);
	expect(
		contextSize(context.system) +
			context.messages.reduce((n, m) => n + contextSize(m.content) + 32, 0),
	).toBeLessThanOrEqual(8000);
});

it("summarizes outstanding bot proposals without accepting them as facts or approval", async () => {
	const messages = batch.messages.filter((m) => m.role === "assistant");
	const summary = "botが持ち物を通知する時刻を質問中。未登録。";
	const result = await organizeMemory(
		{ ...batch, thread: "example", messages, previousSummary: "持ち物の相談" },
		[],
		{
			async generate(input) {
				const data = JSON.parse(input.messages[0]?.content ?? "{}");
				expect(data.summaryOnly).toBe(true);
				expect(data.messages).toEqual(messages);
				expect(data.previousSummary).toBe("持ち物の相談");
				return JSON.stringify({
					title: "持ち物",
					status: "waiting",
					summary,
					updates: [update],
					retire: [{}],
					profiles: [{}],
				});
			},
		},
		now,
	);
	expect(result).toEqual({
		summary,
		topic: { title: "持ち物", status: "waiting" },
		updates: [],
		retire: [],
		profiles: [],
	});
});
it("ignores ungrounded actions without losing the summary", async () => {
	const next = { source: "u1", action: "買う", owner: null, revisitAt: null };
	for (const nextAction of [
		{ ...next, source: "a1" },
		{ ...next, source: "other" },
		{ ...next, owner: "other" },
		{ ...next, revisitAt: now + 30 * 86400000 },
		{ ...next, action: "https://example.invalid" },
	]) {
		const result = await organizeMemory(
			{ ...batch, thread: "t" },
			[],
			{
				generate: async () =>
					JSON.stringify({
						summary: "会話",
						title: "旅行",
						status: "active",
						updates: [],
						retire: [],
						nextAction,
					}),
			},
			now,
		);
		expect(result).toMatchObject({ summary: "会話", topic: { nextAction: null } });
	}
});

it("reviews only new family requests and keeps valid summaries when the additional field is invalid", async () => {
	const request = {
		...batch,
		messages: batch.messages.map((m) => ({ ...m, text: "明日通知して" })),
	};
	const once = { source: "u1", expected: "once" };
	const evaluate = async (reviews: unknown, summaryOnly = false) => {
		const generate = async () =>
			JSON.stringify({ summary: "要約", updates: [], retire: [], reviews });
		const result = await organizeMemory({ ...request, summaryOnly }, [], { generate }, now);
		expect(result.summary).toBe("要約");
		return result.reviews;
	};
	expect(await evaluate([once, { source: "a1", expected: "once" }])).toEqual([once]);
	expect(await evaluate([once], true)).toBeUndefined();
	for (const invalid of [
		undefined,
		{},
		[null],
		[once, once],
		[{ ...once, source: "another" }],
		[{ ...once, extra: 1 }],
		[{ ...once, expected: "wrong" }],
	]) {
		expect(await evaluate(invalid)).toEqual([{ source: "u1", expected: "uncertain" }]);
	}
});
it("reviews a choice without turning it into family memory or permission", async () => {
	const source = "postback:synthetic";
	const messages = batch.messages
		.filter((m) => m.role === "user")
		.map((m) => ({ ...m, id: source, text: "選択した回答: 洋食" }));
	const generate = async () =>
		JSON.stringify({
			summary: "条件",
			updates: [],
			retire: [],
			profiles: [],
			reviews: [{ source, expected: "search" }],
		});
	const result = await organizeMemory({ ...batch, messages }, [], { generate }, now);
	expect(result.reviews).toEqual([{ source, expected: "search" }]);
	expect(result.updates).toEqual([]);
	expect(result.profiles).toEqual([]);
	expect(
		(await organizeMemory({ ...batch, messages, summaryOnly: true }, [], { generate }, now))
			.reviews,
	).toBeUndefined();
});

it("gives time-sensitive family requests priority over button labels in the bounded review", async () => {
	const user = batch.messages.find((m) => m.role === "user");
	if (!user) throw Error("missing user");
	const messages = [
		{ ...user, text: "明日になったら声かけて" },
		...Array.from({ length: 9 }, (_, i) => ({ ...user, id: `postback:${i}`, text: "通知" })),
	];
	const reviews = [{ source: user.id, expected: "once" }];
	const result = await organizeMemory(
		{ ...batch, messages },
		[],
		{ generate: async () => JSON.stringify({ summary: "要約", updates: [], retire: [], reviews }) },
		now,
	);
	expect(result.reviews).toContainEqual(reviews[0]);
	expect(result.reviews).toHaveLength(8);
});

import {
	organizationCandidates,
	relevantMemories,
} from "../../src/application/memory/memory-commands";
it("limits facts in replies but keeps the prior subject and key available to the organizer", async () => {
	const original = { ...update, id: "m1", updatedAt: now };
	const facts = [
		original,
		{ ...original, subject: "other" },
		{ ...original, subject: "family", expiresAt: now },
	];
	expect(relevantMemories(facts, "明日の外出は？", "person-a", now)).toEqual([]);
	expect(relevantMemories(facts, "夕食の相談", "person-a", now)).toEqual([original]);
	expect(relevantMemories(facts, "夕食", null, now)).toEqual([]);
	const place = { ...original, id: "m2", text: "展示館へは徒歩で行く" };
	expect(relevantMemories(facts, "何時だっけ", "person-a", now, "夕食")).toEqual([original]);
	expect(relevantMemories([...facts, place], "展示館", "person-a", now, "夕食")).toEqual([
		place,
		original,
	]);
	expect(relevantMemories(facts, "何時だっけ", null, now, "夕食")).toEqual([]);
	const prior = organizationCandidates([original], "今後は18時にするよ");
	expect(prior).toEqual([original]);
	const corrected = { ...update, text: "普段の夕食は18時" };
	const source = {
		...batch,
		messages: batch.messages.map((m) => ({ ...m, text: "今後は18時にするよ" })),
	};
	expect((await organizeMemory(source, prior, generator([corrected]), now)).updates).toEqual([
		corrected,
	]);
	expect(
		(await organizeMemory(source, [], generator([{ ...update, key: "explicit:fake" }]), now))
			.updates,
	).toEqual([]);
});

it("keeps a one-time exception out of durable preferences", async () => {
	const fact = { ...update, id: "a", updatedAt: now, key: "好み:外出", text: "外出は屋内を優先" };
	const current = {
		...batch,
		messages: batch.messages.map((m) => ({ ...m, text: "今回は屋外にしよう" })),
	};
	const result = await organizeMemory(
		current,
		[fact],
		{
			generate: async (input) => {
				expect(input.system).toContain("今回だけの希望は以前の好みを変更せず");
				return JSON.stringify({ summary: "今回は屋外", updates: [], retire: [] });
			},
		},
		now,
	);
	expect(result.updates).toHaveLength(0);
	expect(result.retire).toHaveLength(0);
});
