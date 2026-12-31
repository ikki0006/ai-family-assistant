import type { Preferences } from "./schedule";
export function manualArea(p: Preferences) {
	return (
		(!p.municipality && !p.locationVersion) ||
		(p.locationVersion === 1 && p.municipality === "練馬区")
	);
}
export function region(city: string) {
	if (/^東京都(?:港区|北区|中央区)$/.test(city)) return city;
	return city.replace(
		/^東京都(?=.+区$)|^神奈川県(?=横浜市)|^埼玉県(?=さいたま市)|^千葉県(?=千葉市)/,
		"",
	);
}
export function homeWeather(city?: string): Preferences["weather"] {
	if (city === "横浜市") return "yokohama";
	if (city === "さいたま市") return "saitama";
	if (city === "千葉市") return "chiba";
	if (
		city &&
		"千代田区 東京都中央区 東京都港区 新宿区 文京区 台東区 墨田区 江東区 品川区 目黒区 大田区 世田谷区 渋谷区 中野区 杉並区 豊島区 東京都北区 荒川区 板橋区 練馬区 足立区 葛飾区 江戸川区"
			.split(" ")
			.includes(city)
	)
		return "tokyo";
	return "off";
}
export function departure(p: Preferences, text: string) {
	if (!p.station || !p.walkMinutes) return "設定で最寄り駅と徒歩分数を教えてください。";
	const input = text.normalize("NFKC").replace(/\s/g, "");
	const times = [
		...input.matchAll(/(?<!\d)([01]?\d|2[0-3])(?::(?=\d{2})|時)([0-5]?\d)(?!\d)分?/gu),
	];
	const rest = input.replace(times[0]?.[0] ?? "", "");
	const margins = [...rest.matchAll(/(\d+)分/g)];
	if (
		times.length !== 1 ||
		!/(?:発車|発の|発に|発[、。？?]|発$|発で|発なら|発まで)/.test(input) ||
		margins.length !== 1 ||
		!input.includes(p.station) ||
		/[\p{Script=Han}ァ-ヶーa-zA-Z]$/u.test(input.split(p.station)[0] ?? "") ||
		!/(?:余裕|ゆとり|バッファ)[はをが]?\d+分|\d+分(?:の?余裕|の?ゆとり|余分|早め|前に|前着|の?バッファ)/.test(
			rest,
		) ||
		/徒歩\d+分|歩いて\d+分/.test(rest) ||
		input.split("駅").length !== 2 ||
		/午前|午後/.test(input)
	)
		return "普段の最寄り駅名と、その駅の発車時刻（24時間表記）、余裕を何分取るか教えてください。";
	const margin = Number(margins[0]?.[1]);
	if (margin > 180) return "余裕は0〜180分で教えてください。";
	const minutes = Number(times[0]?.[1]) * 60 + Number(times[0]?.[2]) - p.walkMinutes - margin;
	const time = new Date(((minutes + 1440) % 1440) * 60000).toISOString().slice(11, 16);
	return `${minutes < 0 ? "前日" : ""}${time}に家を出るのが目安です。${p.station}まで徒歩${p.walkMinutes}分、余裕${margin}分で計算しました。`;
}
