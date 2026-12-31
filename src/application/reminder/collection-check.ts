import { formatJst } from "../../core/jst";
import { daysIn, shiftDay, validPeriod } from "../../domain/reminders/period";
import type { GarbageSchedule } from "../ports/garbage-schedule";
import type { CheckState } from "../ports/public-checks";
import { evidence } from "../proactive/refresh";
export const holidayUrl =
	"https://www.city.nerima.tokyo.jp/kurashi/gomi/oshirase/nennmatunensi.html";
export const districts = ["176", "177_178", "179"] as const;
type District = (typeof districts)[number];
const rows = { 176: 23, "177_178": 42, 179: 42 };
const day = 86400000;

export function season(date: string) {
	return Number(date.slice(0, 4)) - (date.slice(5, 7) === "01" ? 1 : 0);
}
// Source-specific uncertainty window. This is never proof of suspension.
export function reviewWindow(year: number) {
	return { from: `${year}-12-31`, through: `${year + 1}-01-03` };
}
export function confirmedPeriod(state: CheckState | null, scope: string, now: number) {
	const record = evidence(state, scope, now);
	if (!record || !state || state.status === "stale") return;
	if (
		record.revision !== undefined &&
		(record.revision > state.revision ||
			(state.status === "ready" && record.revision !== state.revision))
	)
		return;
	const year = Number(scope.slice(0, 4));
	const value = record.value;
	// Only the old all-district proof covered this exact interval.
	const period =
		value === "closed" ? { from: `${year}-12-31`, through: `${year + 1}-01-03` } : value;
	if (
		validPeriod(period) &&
		period.from.startsWith(`${year}-12-`) &&
		period.through.startsWith(`${year + 1}-01-`)
	)
		return period;
}
// Intersection of the actual gaps between the last and first collections across every district.
export function commonBreak(tables: string[], year: number) {
	if (!districts.every((d, i) => validTable(tables[i] ?? "", d, year))) return;
	const dates = [
		...tables
			.slice(0, districts.length)
			.join("\n")
			.normalize("NFKC")
			.replace(/[ \t]/gu, "")
			.matchAll(/(12|1)\/(\d{1,2})\(/gu),
	];
	const end = Math.max(...dates.filter((m) => m[1] === "12").map((m) => Number(m[2])));
	const start = Math.min(...dates.filter((m) => m[1] === "1").map((m) => Number(m[2])));
	if (end >= 31 || start <= 1) return;
	return {
		from: shiftDay(`${year}-12-${String(end).padStart(2, "0")}`, 1),
		through: shiftDay(`${year + 1}-01-${String(start).padStart(2, "0")}`, -1),
	};
}
// Accept only a complete, known municipal layout. Each row must cover every category on both sides.
export function districtClosed(text: string, code: District, year: number) {
	return (
		validTable(text, code, year) &&
		!/12\/31\(|1\/0?[1-3]\(/u.test(text.normalize("NFKC").replace(/[ \t]/gu, ""))
	);
}
function validTable(text: string, code: District, year: number) {
	const normalized = text.normalize("NFKC").replace(/[ \t]/g, "");
	const title = `令和${year - 2018}年度年末年始の資源回収・ごみ収集日一覧(〒${code.replace("_", "・")}地区)`;
	if (
		!normalized.includes(title) ||
		!normalized.includes("年内最終日") ||
		!normalized.includes("年始開始日")
	)
		return false;
	const headings = normalized
		.split("\n")
		.filter((l) => !l.includes("/") && !l.includes("について"))
		.join("");
	if (
		!["可燃", "不燃", "プラスチック", "古紙", "びん・缶", "ペットボトル"].every(
			(label) => headings.split(label).length - 1 === (code === "176" ? 2 : 4),
		) ||
		/訂正|変更|臨時|振替|例外|[0-9]月[0-9]+日/u.test(normalized)
	)
		return false;
	const table = normalized.split("\n").filter((line) => line.includes("/"));
	const width = code === "177_178" ? 4 : 5;
	const names = new Set(table.map((line) => line.split("12/")[0]));
	return (
		table.length === rows[code] &&
		names.size === table.length &&
		!names.has("") &&
		table.every((line) => completeRow(line, width, year))
	);
}
function completeRow(line: string, width: number, year: number) {
	const [left, right] = line.split(/(?:12\/\d+\(.\))+/u);
	if (!left || left !== right?.split("1/")[0]) return false;
	const dates = [...line.matchAll(/(12|1)\/(\d{1,2})\(([日月火水木金土])\)/gu)];
	if (dates.length !== 2 * width || line.split("/").length !== dates.length + 1) return false;
	return dates.every(([, month, num, weekday], i) => {
		const d = Number(num);
		const end = i < width;
		if (end ? month !== "12" || d < 1 || d > 31 : month !== "1" || d < 1 || d > 31) return false;
		const date = new Date(Date.UTC(end ? year : year + 1, Number(month) - 1, d));
		return "日月火水木金土"[date.getUTCDay()] === weekday;
	});
}
export function collectionOpportunity(
	now: number,
	state: CheckState | null,
	explicit = false,
	suffix = "",
) {
	const date = formatJst(now).slice(0, 10);
	const year = season(date);
	const review = reviewWindow(year);
	const start = Date.parse(shiftDay(review.from, -37));
	const until = Date.parse(`${review.through}T00:00:00+09:00`) + day;
	const recheck = shiftDay(review.from, -3);
	const offset = (Date.parse(date) - start) / day;
	if (offset < 0 || now >= until) return;
	const scope = String(year) + suffix;
	const cached = confirmedPeriod(state, scope, now) && evidence(state, scope, now);
	const critical = date >= shiftDay(review.from, -7);
	const window = critical ? date : String(Math.floor(offset / 7));
	if (
		!explicit &&
		cached &&
		(cached.checked >= Date.parse(`${recheck}T00:00:00+09:00`) || date < recheck)
	)
		return;
	if (explicit && cached && now - cached.checked < 3600000) return;
	const manual = `${window}/explicit/${Math.floor(now / 3600000)}`;
	const previous =
		state?.scope === scope && state.window.startsWith(`${window}/explicit/`)
			? state.window
			: window;
	return { scope, window: explicit ? manual : previous, until };
}
export function applyClosure(
	schedule: GarbageSchedule,
	state: CheckState | null,
	now: number,
	suffix = "",
): GarbageSchedule {
	const year = season(formatJst(now));
	const closure = confirmedPeriod(state, String(year) + suffix, now);
	if (!closure) return schedule;
	const days = daysIn(closure);
	const overrides = { ...schedule.overrides };
	for (const date of days) overrides[date] ??= [];
	return { ...schedule, overrides, closure };
}
