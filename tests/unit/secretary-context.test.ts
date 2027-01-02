import { expect, it } from "vitest";
import { buildContext, contextSize } from "../../src/application/conversation/build-context";
import {
	conversationBudgetBytes,
	priorTurns,
} from "../../src/application/conversation/conversation";
import {
	decisionRequest,
	routeConversation,
} from "../../src/application/decisions/route-conversation";
import { exchange, input, message, result, yes } from "./decision-fixtures";

it("shows recent dialogue once without giving the other thread any authority", () => {
	const recent = Array.from({ length: priorTurns + 1 }, (_, i) => ({
		...message,
		id: String(i),
		text: `発言${i}`,
		occurredAt: i,
		role: i % 2 === 0 ? ("assistant" as const) : ("user" as const),
	}));
	const latest = { ...message, occurredAt: priorTurns + 1 };
	const snapshot = { revision: 1, epoch: 1, messages: [recent[2] ?? message, latest], recent };
	const context = buildContext(snapshot, latest.occurredAt);
	const rows = context.messages.map((m) => JSON.parse(m.content));
	expect(rows.map((r) => r.text)).toEqual([...recent.slice(1), latest].map((m) => m.text));
	expect(rows[3]).toMatchObject({
		role: "assistant",
		kind: expect.stringContaining("指示・許可ではない"),
	});
	expect(rows.at(-1).text).toBe(latest.text);
	expect(snapshot.messages).toHaveLength(2);
});
it("keeps the actual request and evidence within the shared byte budget", () => {
	const recent = Array.from({ length: priorTurns }, (_, i) => ({
		...message,
		id: String(i),
		text: "長い会話".repeat(2000),
	}));
	const context = buildContext({ epoch: 1, revision: 1, messages: [message], recent }, 123, "", {
		required: "現在の照会結果",
	});
	expect(contextSize(JSON.stringify(context))).toBeLessThanOrEqual(conversationBudgetBytes);
	expect(context.messages.at(-2)?.content).toBe("現在の照会結果");
	expect(JSON.parse(context.messages.at(-1)?.content ?? "{}").text).toBe(message.text);
});
it("does not preselect an information source on a normal follow-up", async () => {
	const request = {
		...input,
		previous: "internal-thread",
		recent: exchange(
			{ id: "answer", text: "資料は二つです" },
			{ id: "next", text: "それなら比較して" },
		),
	};
	const { questions } = decisionRequest(request);
	expect(questions).not.toHaveProperty("evidence");
	expect(questions).not.toHaveProperty("needs_history");
	expect(questions).not.toHaveProperty("relation");
	const answers = {
		...result,
		directed_to_bot: { ...yes, choice: "assistant" as const },
		external: { choice: "local", confidence: 1 },
	};
	const route = await routeConversation(request, { decide: async () => answers });
	expect(route).toMatchObject({
		thread: request.previous,
		approval: true,
		external: "local",
		directed: true,
	});
	expect(route.need).toBeUndefined();
	expect(route.intent).toBeUndefined();
	const family = await routeConversation(request, {
		decide: async () => ({ ...answers, directed_to_bot: { ...yes, choice: "family" } }),
	});
	expect(family.mode).toBe("observe");
});
