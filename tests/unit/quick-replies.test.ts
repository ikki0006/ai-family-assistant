import { expect, it } from "vitest";
import { parseReplyChoices } from "../../src/application/conversation/reply-choices";
import { textMessage } from "../../src/infrastructure/line/text-message";
import { parseWebhook } from "../../src/presentation/router/line-webhook";
it("validates expected answers and preserves ordinary text", () => {
	expect(parseReplyChoices('{"text":"確認？","choices":["はい","いいえ"]}')).toEqual({
		text: "確認？",
		choices: ["はい", "いいえ"],
	});
	expect(parseReplyChoices('{"question":true,"text":"希望日をどうぞ","choices":[]}')).toEqual({
		question: true,
		text: "希望日をどうぞ",
		choices: [],
	});
	expect(parseReplyChoices('{"text":"回答","question":"true"}').question).toBeUndefined();
	expect(parseReplyChoices("回答です")).toEqual({ text: "回答です", choices: [] });
	expect(parseReplyChoices('{"text":"確認？","choices":["はい","はい"]}').choices).toEqual([]);
});
it("sends opaque postback choices and accepts postback webhook events", () => {
	const data = `qr:${"a".repeat(36)}`;
	expect(textMessage("確認？", [{ label: "はい", data, displayText: "はい" }])).toMatchObject({
		quickReply: { items: [{ action: { type: "postback", data, displayText: "はい" } }] },
	});
	const event = {
		type: "postback",
		webhookEventId: "click",
		timestamp: 1,
		replyToken: "reply",
		source: { type: "group", groupId: "group", userId: "speaker" },
		postback: { data },
	};
	expect(parseWebhook(JSON.stringify({ events: [event] }))).toMatchObject([
		{ postback: data, speaker: "speaker", mentioned: false },
	]);
	expect(
		parseWebhook(
			JSON.stringify({ events: [{ ...event, postback: { data: "arbitrary-command" } }] }),
		),
	).toEqual([]);
});

it("extracts trailing quick reply JSON once and removes LINE-incompatible emphasis", () => {
	const payload = JSON.stringify({ text: "確認しますか？", choices: ["はい", "いいえ"] });
	for (const suffix of [payload, `\x60\x60\x60json\n${payload}\n\x60\x60\x60`])
		expect(parseReplyChoices(`**確認しますか？**\n${suffix}`)).toEqual({
			text: "確認しますか？",
			choices: ["はい", "いいえ"],
		});
	expect(parseReplyChoices("## ご案内\n**本文**").text).toBe("ご案内\n本文");
	expect(parseReplyChoices('例\n{"other":"value"}').text).toBe('例\n{"other":"value"}');
});

it("keeps a single LINE question when choices precede or follow the visible text", () => {
	for (const raw of [
		'{"text":"確認？","choices":["詳細"]}\n**確認？**',
		'確認？\n{"choices":["詳細"]}',
	]) {
		expect(parseReplyChoices(raw)).toEqual({ text: "確認？", choices: ["詳細"] });
	}
	expect(parseReplyChoices("[詳細](https://example.com)").text).toBe("詳細\nhttps://example.com");
});

it("hides a truncated choices envelope without inventing actions", () => {
	expect(parseReplyChoices('確認？\n{"text":"確認？","choices":["詳細",')).toEqual({
		text: "確認？",
		choices: [],
	});
	expect(parseReplyChoices('{"choices":["詳細"').text).not.toContain("choices");
});
