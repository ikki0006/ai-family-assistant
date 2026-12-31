import { z } from "zod";
import { type Forecast, type Zone, zones } from "../../domain/proactive/weather";
import { publicBytes } from "./response";
const number = z.number().int();
export const forecastSchema = z.object({
	issued: number,
	rain: z.array(z.object({ at: number, chance: number.min(0).max(100), end: number.optional() })),
	temperatures: z.array(z.object({ at: number, c: number.min(-50).max(60) })),
});
const area = z.object({
	area: z.object({ code: z.string() }),
	pops: z.array(z.string()).optional(),
	temps: z.array(z.string()).optional(),
});
const report = z.object({
	reportDatetime: z.string(),
	timeSeries: z.array(z.object({ timeDefines: z.array(z.string()), areas: z.array(area) })),
});
export function parseForecast(input: unknown, zone: Zone): Forecast {
	const data = report.parse(Array.isArray(input) ? input[0] : null);
	const [, region, city] = zones[zone];
	const rain: Forecast["rain"] = [];
	const temperatures: Forecast["temperatures"] = [];
	for (const series of data.timeSeries) {
		const pops = series.areas.find((a) => a.area.code === region)?.pops;
		const temps = series.areas.find((a) => a.area.code === city)?.temps;
		series.timeDefines.forEach((date, i) => {
			const at = Date.parse(date);
			if (pops?.[i]?.match(/^\d+$/)) rain.push({ at, chance: Number(pops[i]) });
			if (temps?.[i]?.match(/^-?\d+$/)) temperatures.push({ at, c: Number(temps[i]) });
		});
	}
	return forecastSchema.parse({ issued: Date.parse(data.reportDatetime), rain, temperatures });
}
export async function readWeather(zone: Zone) {
	const file = zones[zone][0];
	const bytes = await publicBytes(
		`https://www.jma.go.jp/bosai/forecast/data/forecast/${file}.json`,
		"application/json",
		100000,
	);
	return parseForecast(JSON.parse(new TextDecoder().decode(bytes)), zone);
}
