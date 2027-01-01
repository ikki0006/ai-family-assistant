import { expect, it } from "vitest";
import {
	clarification,
	linkedAnswers,
	precedingExchange,
} from "../../src/application/conversation/continuation";

const user = {
	role: "user" as const,
	speaker: "p",
	text: "出発はいつ？",
	id: "ask",
	day: "",
	occurredAt: 0,
};
const reply = {
	...user,
	role: "assistant" as const,
	speaker: "assistant",
	text: "家を出るのは９：００～９：１５です。",
	id: "reply",
	occurredAt: 1000,
};
const latest = { ...user, text: "家を出る１５分前に通知して！", id: "next", occurredAt: 2000 };

it("only continues the same speaker's uninterrupted recent exchange", () => {
	expect(clarification(latest.text, reply.text, "departure")).toContain("15分前");
	expect(precedingExchange([user, reply, { ...latest, text: "他には？" }])?.reply.id).toBe("reply");
	expect(precedingExchange([user, reply, { ...latest, speaker: "other" }])).toBeUndefined();
	expect(precedingExchange([user, reply, user, latest])).toBeUndefined();
	expect(precedingExchange([user, reply, { ...latest, occurredAt: 301001 }])?.reply.id).toBe(
		"reply",
	);
	expect(precedingExchange([user, reply, { ...latest, occurredAt: 999 }])).toBeUndefined();
	expect(clarification(latest.text, "映画は9時からです。", "departure")).toBeUndefined();
});
it.each(["ママ、家を出る１５分前に通知して", "ありがとう", "明日も雨かな", "了解"])(
	"leaves %s to ordinary routing",
	(text) => {
		expect(clarification(text, reply.text, "independent")).toBeUndefined();
	},
);

function deliveredReplies(...args: Parameters<typeof linkedAnswers>) {
	return linkedAnswers(...args).map((answer) => answer.text);
}

it("carries only linked assistant answers up to the previous reply, across no speaker or topic boundary", () => {
	const older = { ...reply, id: "answer:a", text: "先の案" };
	const recent = { ...reply, id: "answer:b", text: "次の案" };
	const sequence = [user, older, { ...user, id: "again", occurredAt: 1000 }, recent, latest];
	expect(deliveredReplies(sequence, recent.id, () => true)).toEqual(["先の案", "次の案"]);
	expect(deliveredReplies(sequence, recent.id, (_, id) => id === recent.id)).toEqual(["次の案"]);
	expect(deliveredReplies(sequence, older.id, () => true)).toEqual([]);
	expect(deliveredReplies(sequence, undefined, () => true)).toEqual([]);
	expect(
		deliveredReplies([{ ...user, speaker: "other" }, ...sequence.slice(1)], recent.id, () => true),
	).toEqual(["次の案"]);
	expect(
		deliveredReplies(
			[user, older, { ...user, id: "postback:approve" }, recent, latest],
			recent.id,
			() => true,
		),
	).toEqual([]);
});
