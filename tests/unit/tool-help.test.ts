import { expect, it } from "vitest";
import { scheduleHelp } from "../../src/application/tools/registry";
it("explains the user-facing choices without showing the model's workflow parameters", () => {
	expect(scheduleHelp(true)).toContain("共有リスト");
	expect(scheduleHelp(true)).not.toContain("plan_job");
	expect(scheduleHelp(true)).not.toContain("Webで");
	expect(scheduleHelp(true, true)).toContain("Webで");
	expect(scheduleHelp(false, false, true)).toContain("依頼者の確認");
	expect(scheduleHelp()).not.toContain("Googleカレンダー");
	expect(scheduleHelp()).not.toContain("共有リスト");
});
