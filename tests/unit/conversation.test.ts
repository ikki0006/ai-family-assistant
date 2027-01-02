import { expect, it, vi } from "vitest";
import { createRespondToMention } from "../../src/application/conversation/respond-to-mention";

const incoming = {
	chatType: "group" as const,
	groupId: "family",
	mentioned: true,
	text: "  今日のおすすめ料理は？  ",
	replyToken: "reply",
};

it.each([
	{ ...incoming, chatType: "user" as const },
	{ ...incoming, chatType: "room" as const },
	{ ...incoming, groupId: "stranger" },
	{ ...incoming, mentioned: false },
	{ ...incoming, text: "  " },
])("does not send excluded messages to the model", async (message) => {
	const reply = vi.fn();
	const generate = vi.fn();
	await createRespondToMention({ reply }, "family", { generate })(message);
	expect(generate).not.toHaveBeenCalled();
	expect(reply).not.toHaveBeenCalled();
});

it("sends only the current trimmed text to the model", async () => {
	const reply = vi.fn();
	const generate = vi.fn().mockResolvedValue("  カレーはいかがですか？  ");
	await createRespondToMention({ reply }, "family", { generate })(incoming);
	expect(generate).toHaveBeenCalledExactlyOnceWith({
		system: expect.any(String),
		messages: [{ role: "user", content: "今日のおすすめ料理は？" }],
	});
	expect(reply).toHaveBeenCalledExactlyOnceWith("reply", "カレーはいかがですか？");
});

it.each(["ping", "x".repeat(2001)])(
	"handles ping and overlong input without paying for generation",
	async (text) => {
		const reply = vi.fn();
		const generate = vi.fn();
		await createRespondToMention({ reply }, "family", { generate })({ ...incoming, text });
		expect(generate).not.toHaveBeenCalled();
		expect(reply).toHaveBeenCalledOnce();
	},
);

it("explains missing AI configuration without affecting ping", async () => {
	const reply = vi.fn();
	await createRespondToMention({ reply }, "family")(incoming);
	expect(reply).toHaveBeenCalledWith("reply", "AIの接続設定がまだ完了していません。");
});

it("sends a safe fallback on generation failure without echoing the exception", async () => {
	const reply = vi.fn();
	const generate = vi.fn().mockRejectedValue(new Error("private key"));
	await createRespondToMention({ reply }, "family", { generate })(incoming);
	expect(reply).toHaveBeenCalledOnce();
	expect(reply.mock.calls[0]?.[1]).not.toContain("private");
});

it("limits long answers without splitting emoji surrogate pairs", async () => {
	const reply = vi.fn();
	const generate = vi.fn().mockResolvedValue("🐟".repeat(3000));
	await createRespondToMention({ reply }, "family", { generate })(incoming);
	const answer = String(reply.mock.calls[0]?.[1]);
	expect(answer.length).toBeLessThan(5000);
	expect(answer.startsWith("🐟".repeat(2000))).toBe(true);
	expect(answer).toContain("ここまで表示");
});

it("does not call the model again or send a second reply after a LINE error", async () => {
	const reply = vi.fn().mockRejectedValue(new Error("LINE failure"));
	const generate = vi.fn().mockResolvedValue("回答");
	await expect(createRespondToMention({ reply }, "family", { generate })(incoming)).rejects.toThrow(
		"LINE failure",
	);
	expect(generate).toHaveBeenCalledOnce();
	expect(reply).toHaveBeenCalledOnce();
});

import { verifiedReply } from "../../src/application/agent/verified-reply";
it("accepts the actual isolated source and refuses a second read after isolation", async () => {
	const read = vi.fn();
	const tools = [{ name: "list_tasks", read, description: "" }];
	const evidence = [{ name: "read_family_calendar", isolated: true as const, output: "" }];
	const turn = { input: { system: "", messages: [] }, allowRecovery: true };
	expect(
		(
			await verifiedReply(
				turn,
				'{"text":"確認済み","source":"read_family_calendar"}',
				evidence,
				tools,
			)
		).answer,
	).toBe("確認済み");
	expect(
		(await verifiedReply(turn, '{"text":"再照会","missing":"list_tasks"}', evidence, tools)).answer,
	).toContain("未確認");
	for (const name of ["read_family_calendar", "read_saved_document"]) {
		const result = await verifiedReply(
			{ ...turn, requiredRead: ["read_family_assets"] },
			"別の記録も取得します",
			[{ name, isolated: true, output: "" }],
			[{ name: "read_family_assets", answerOnly: "direct", read, description: "" }],
		);
		expect(result.answer).toContain("未確認");
	}
	expect(read).not.toHaveBeenCalled();
});

it("checks all delivered lists before answering a combined follow-up and only supplements missing sources", async () => {
	const finishRead = vi.fn().mockResolvedValue("両方を確認");
	const turn = {
		input: { system: "", messages: [{ role: "user" as const, content: "両方は？" }] },
		allowRecovery: true,
		requiredRead: ["list_tasks", "list_collections"],
		finishRead,
	};
	const supplied = [{ name: "list_tasks", output: "予定" }];
	const read = vi.fn().mockResolvedValue("買い物");
	const tools = [{ name: "list_collections", description: "", read }];
	expect((await verifiedReply(turn, "未確認", supplied, tools)).answer).toBe("両方を確認");
	expect(read).toHaveBeenCalledOnce();
	for (const item of ["予定", "買い物"])
		expect(JSON.stringify(finishRead.mock.calls)).toContain(item);
	expect((await verifiedReply(turn, "確認済み", supplied, [])).answer).toContain("未確認");
	expect(finishRead).toHaveBeenCalledOnce();
});
