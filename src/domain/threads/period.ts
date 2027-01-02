import { formatJst } from "../../core/jst";
import { shiftMonth } from "../assets/spending";
function periods(text: string) {
	const input = text.normalize("NFKC").replace(/\s/g, "");
	const dates = input.match(
		/(?:[12]\d{3}年|今年の?|去年の?|昨年の?)?\d+月|[12]\d{3}[-/]\d{1,2}|先々月|先月|今月|来月|昨年|去年|今年|来年|再来月|[12]\d{3}年/g,
	);
	return dates;
}
export function adjacentMonths(text: string, at: number) {
	const tokens = periods(text);
	if (tokens?.length !== 2) return;
	const [a, b] = tokens.map((t) => period(t, at)).sort();
	if (a && b && shiftMonth(a, 1) === b) return b;
}
export function period(text: string, at: number) {
	const now = formatJst(at).slice(0, 7);
	const dates = periods(text);
	if (!dates) return;
	const token = dates[0];
	if (dates.length !== 1 || !token) return null;
	if (token === "先々月") return shiftMonth(now, -2);
	if (token === "先月") return shiftMonth(now, -1);
	if (token === "今月") return now;
	const m = /^(?:(\d{4})[年/-]|(今年|去年|昨年)の?)?(\d{1,2})月?$/.exec(token);
	if (!m?.[3] || Number(m[3]) < 1 || Number(m[3]) > 12) return null;
	const year = Number(now.slice(0, 4));
	const prior = m[2] ? m[2] !== "今年" : Number(m[3]) > Number(now.slice(5));
	const value = `${m[1] ?? String(year - Number(prior))}-${m[3].padStart(2, "0")}`;
	return value <= now ? value : null;
}
