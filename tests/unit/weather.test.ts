import { expect, it } from "vitest";
import { dayStart, defaults, slots } from "../../src/domain/proactive/schedule";
import { weatherAdvice, weatherOpportunity } from "../../src/domain/proactive/weather";
import { parseForecast } from "../../src/infrastructure/public/weather";
const day = "2030-01-01";
const at = (h: number) => dayStart(day) + h * 3600000;
const p = { ...defaults, weather: "tokyo" as const, conversations: false, preparation: false };
const slot = slots(p, at(8))[0];
if (!slot) throw Error("slot missing");
const data = (chance: string, high: string) => [
	{
		reportDatetime: new Date(at(5)).toISOString(),
		timeSeries: [
			{
				timeDefines: [new Date(at(18)).toISOString()],
				areas: [{ area: { code: "130010" }, pops: [chance] }],
			},
			{
				timeDefines: [new Date(at(9)).toISOString()],
				areas: [{ area: { code: "44132" }, temps: [high] }],
			},
		],
	},
];
it("only looks ahead to usable slots and honors the morning switch", () => {
	expect(weatherOpportunity(defaults, at(7.5))).toBeUndefined();
	expect(weatherOpportunity(p, at(7.5))).toMatchObject({ scope: "tokyo/0", window: String(at(5)) });
	expect(weatherOpportunity(p, at(7.5), () => false)).toBeUndefined();
	expect(weatherOpportunity(p, at(7.5 + 24 * 4))).toBeUndefined();
	expect(weatherOpportunity({ ...p, morningAt: "08:15" }, at(7.5))).toBeUndefined();
	expect(weatherOpportunity({ ...p, morningAt: "08:15" }, at(7.75))).toBeDefined();
	const off = { ...p, morning: false };
	expect(weatherOpportunity(off, at(7.5))).toBeUndefined();
	expect(weatherOpportunity(off, at(11.5))).toBeDefined();
	expect(weatherOpportunity({ ...off, level: "quiet" }, at(11.5))).toBeUndefined();
	expect(weatherOpportunity({ ...p, quietTo: "10:00" }, at(7.5))).toBeUndefined();
});
it("uses the correct area, station and cycle, grouping probabilities by action", () => {
	const forecast = parseForecast(data("50", "20"), "tokyo");
	const morning = weatherAdvice(p, slot, at(8), forecast);
	expect(morning?.message).toContain("18〜24時");
	const noon = slots(p, at(12))[0];
	if (!noon) throw Error("slot missing");
	expect(weatherAdvice(p, noon, at(12), forecast)).toBeUndefined();
	expect(
		weatherAdvice(p, noon, at(12), { ...parseForecast(data("60", "20"), "tokyo"), issued: at(11) })
			?.key,
	).toBe(morning?.key);
	expect(weatherAdvice(p, slot, at(8), parseForecast(data("90", "35"), "chiba"))).toBeUndefined();
	expect(weatherAdvice(p, slot, at(8), parseForecast(data("", ""), "tokyo"))).toBeUndefined();
	expect(weatherAdvice(p, slot, at(8), parseForecast(data("40", "25"), "tokyo"))).toBeUndefined();
	expect(weatherAdvice(p, slot, at(8), parseForecast(data("0", "32"), "tokyo"))?.key).toContain(
		"heat",
	);
	expect(weatherAdvice(p, slot, at(8), parseForecast(data("0", "5"), "tokyo"))?.key).toContain(
		"cold",
	);
	expect(() => parseForecast(data("200", "0"), "tokyo")).toThrow();
});
