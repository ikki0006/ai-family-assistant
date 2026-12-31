import { expect, it } from "vitest";
import { departure, homeWeather, region } from "../../src/domain/proactive/home";
import { defaults } from "../../src/domain/proactive/schedule";
it("does not assume Tokyo for an ambiguous city", () => {
	expect(homeWeather(region("北区"))).toBe("off");
	expect(homeWeather(region("東京都北区"))).toBe("tokyo");
});
const p = { ...defaults, station: "架空駅", walkMinutes: 12 };
it("uses one explicit departure and buffer and never estimates a route", () => {
	expect(departure(p, "架空駅まで20分かかる。08:30発なら何分前に出れば？")).toContain("教えて");
	expect(departure(p, "架空駅に08:30着、5分待つ")).toContain("教えて");
	expect(departure(p, "架空駅まで20分かかる。08:30発なら何時に出る？")).toContain("教えて");
	expect(departure(p, "架空駅の8時5分発、余裕5分")).toContain("07:48");
	expect(departure(p, "架空駅で00:10発、余裕5分")).toContain("前日23:53");
	expect(departure(p, "西架空駅で00:10発、余裕5分")).toContain("教えて");
	expect(departure(p, "架空駅で08:30発")).toContain("教えて");
	expect(departure(p, "架空駅で08:30発、徒歩7分")).toContain("教えて");
	expect(departure({ ...p, walkMinutes: null }, "架空駅で08:30発、余裕5分")).toContain("教えて");
});
