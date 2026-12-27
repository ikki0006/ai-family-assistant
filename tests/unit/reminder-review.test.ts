import { expect, it } from "vitest";
import { correctReminderClaim, reviewTime } from "../../src/domain/reminders/review";

const now = Date.parse("2030-01-01T00:00:00+09:00");
it("recovers only an explicit single future time in JST", () => {
	const expected = Date.parse("2030-02-02T08:05:00+09:00");
	for (const input of [
		"２０３０年２月２日８時５分に通知して",
		"2030/2/2 8:05に知らせて",
		"2030-02-02 08:05にリマインドしてね",
	]) {
		expect(reviewTime(input, now)).toBe(expected);
		expect(reviewTime(input, expected)).toBeUndefined();
	}
	for (const date of [
		"2030年2月30日10時",
		"2030年2月1日9時から10時",
		"明日の9時",
		"出発20分前",
		"2030年2月2日8時半",
		"2030年2月2日8時の前日",
		"2030年2月2日8時以降",
		"2030年2月2日8時前後",
		"2030年2月2日8時と9時",
		"2030年2月2日8時ごろ",
		"毎週2030年2月2日8時",
		"2030年2月2日8時の15分前",
	]) {
		expect(reviewTime(`${date}に通知して`, now), date).toBeUndefined();
	}
});
it("does not replace clarification or treat a cancellation as a new registration", () => {
	expect(correctReminderClaim("明日通知して", "通知しますか？", now)).toBeUndefined();
	expect(correctReminderClaim("通知を停止して", "設定しました", now)).toBeUndefined();
	expect(correctReminderClaim("通知して", "登録しました。", now)).toContain("確認できていません");
});
