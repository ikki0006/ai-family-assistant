import type { CollectionRule, GarbageSchedule } from "../../application/ports/garbage-schedule";
import { publicBytes } from "./response";
const pages = ["a", "ka", "sa", "ta", "na", "ha", "maya"];
const url = "https://www.city.nerima.tokyo.jp/kurashi/gomi/wakekata/ichiran/";
const labels = ["可燃ごみ", "不燃ごみ", "容器包装プラスチック・古紙", "びん・缶", "ペットボトル"];
function rows(html: string, year: number) {
	const data = html.normalize("NFKC").replace(/\s/g, "");
	const n = year - 2018;
	if (!data.includes(`の地域(令和${n}年度)</caption>`)) return [];
	const [header, ...body] = Array.from(html.matchAll(/<tr\b[^>]*>(.*?)<\/tr>/gs), (m) =>
		Array.from((m[1] ?? "").matchAll(/<t[dh]\b[^>]*>(.*?)<\/t[dh]>/gs), (c) =>
			(c[1] ?? "").normalize("NFKC").replace(/<[^>]*>|\s/g, ""),
		),
	);
	const expected = [
		"町名",
		"丁目",
		"可燃ごみ",
		"不燃ごみ",
		"容器包装プラスチック(注釈)・古紙(新聞、ダンボール等)",
		"びん・缶",
		"ペットボトル",
		`令和${n}年4月~${n + 1}年3月`,
	];
	if (
		JSON.stringify(header) !== JSON.stringify(expected) ||
		body.some((r) => r.length !== 8 || !r[0] || !r[1])
	)
		return [];
	return body;
}
function matches(area: string, chome: number) {
	if (area === "全域") return true;
	return area
		.replaceAll("丁目", "")
		.split("・")
		.some((s) => {
			const [a, b = a] = s.split("~").map(Number);
			return a !== undefined && b !== undefined && a <= chome && chome <= b;
		});
}
function rulesFor(label: string, cell: string): CollectionRule[] {
	const weekday = (s: string) => "日月火水木金土".indexOf(s[0] ?? "?");
	if (label === "不燃ごみ") {
		const m = /^第(1・3|2・4)([月火水木金土])曜$/.exec(cell);
		return m?.[1] && m[2]
			? [{ label, weekday: weekday(m[2]), weeks: m[1].split("・").map(Number) }]
			: [];
	}
	const pattern =
		label === "可燃ごみ" ? /^[月火水木金土]曜・[月火水木金土]曜$/ : /^[月火水木金土]曜$/;
	return pattern.test(cell) ? cell.split("・").map((d) => ({ label, weekday: weekday(d) })) : [];
}
export function weeklySchedule(
	html: string[],
	district: string,
	year: number,
): GarbageSchedule | null {
	const tables = html.map((h) => rows(h, year));
	if (tables.some((t) => !t.length)) return null;
	return matchDistrict(tables, district, year);
}
function matchDistrict(tables: string[][][], district: string, year: number) {
	const town = district.replace(/\d+丁目$/, "");
	const chome = Number(district.slice(town.length).replace("丁目", ""));
	const local = tables.flat().filter((r) => r[0] === town);
	// Exclusions by block or building cannot be resolved from a town and chome.
	if (
		local.some((r) => !/^(?:全域|[1-9](?:[~・][1-9])*(?:丁目・[1-9]~[1-9])?丁目)$/.test(r[1] ?? ""))
	)
		return null;
	const options = local.filter((r) => matches(r[1] ?? "", chome));
	const row = options[0];
	if (!row || options.length !== 1) return null;
	const rules = labels.flatMap((l, i) => rulesFor(l, row[i + 2] ?? ""));
	if (rules.length !== 6) return null;
	return { validFrom: `${year}-04-01`, validThrough: `${year + 1}-03-31`, rules, overrides: {} };
}
export async function nerimaWeekly(district: string, year: number, fetcher: typeof fetch = fetch) {
	const html = await Promise.all(
		pages.map(async (page) =>
			new TextDecoder().decode(
				await publicBytes(`${url}${page}_gyochiiki.html`, "text/html", 200000, fetcher),
			),
		),
	);
	const tables = html.map((h) => rows(h, year));
	if (tables.some((t) => !t.length)) return null;
	return matchDistrict(tables, district, year) ?? "unmatched";
}
