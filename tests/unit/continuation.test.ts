import { expect, it } from "vitest";
import { immediateContinuation } from "../../src/application/conversation/continuation";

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
	expect(immediateContinuation([user, reply, latest])?.clarification).toContain("15分前");
	expect(immediateContinuation([user, reply, { ...latest, text: "他には？" }])?.replyId).toBe(
		"reply",
	);
	expect(immediateContinuation([user, reply, { ...latest, speaker: "other" }])).toBeUndefined();
	expect(immediateContinuation([user, reply, user, latest])).toBeUndefined();
	expect(immediateContinuation([user, reply, { ...latest, occurredAt: 301001 }])).toBeUndefined();
	expect(
		immediateContinuation([user, { ...reply, text: "映画は9時からです。" }, latest]),
	).toBeUndefined();
});
it.each(["ママ、家を出る１５分前に通知して", "ありがとう", "明日も雨かな", "了解"])(
	"leaves %s to ordinary routing",
	(text) => {
		expect(immediateContinuation([user, reply, { ...latest, text }])).toBeUndefined();
	},
);
