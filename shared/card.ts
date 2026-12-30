// Only fixed messages from this class may be returned to the family chat.
export class CardCsvError extends Error {}

export type Row = { key: string; day: string; shop: string; yen: number };
export function clean(s: string) {
	const v = s
		.normalize("NFKC")
		.trim()
		.replace(/^¥|円$/g, "")
		.trim();
	return /^\d{1,3}(,\d{3})+(\.\d+)?$/.test(v) ? v.replaceAll(",", "") : v;
}
export function amount(raw: string) {
	const value = clean(raw);
	if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)))
		throw new CardCsvError("整数の金額を入力してください。");
	return Number(value);
}
export type Preview = Row & { include: boolean; duplicate: boolean };
function split(text: string) {
	const rows: string[][] = [];
	let row: string[] = [];
	// A field must end at a delimiter. Sticky matching rejects any malformed gap.
	const field = /(?:"((?:[^"]|"")*)"|([^,"\n]*))([,\n])/y;
	while (field.lastIndex < text.length) {
		const match = field.exec(text);
		if (!match) throw new CardCsvError("CSVの引用符を確認してください。");
		row.push((match[1]?.replaceAll('""', '"') ?? match[2] ?? "").trim());
		if (row.length > 256 || rows.length > 10000) throw new CardCsvError("CSVが大きすぎます。");
		if (match[3] === "\n") {
			if (row.some(Boolean)) rows.push(row);
			row = [];
		}
	}
	return rows;
}
function column(names: string[], primary: RegExp, other?: RegExp) {
	const hits = names.flatMap((s, i) => (primary.test(s) ? [i] : []));
	if (hits.length > 1)
		throw new CardCsvError("候補の列が複数あります。必要な列だけ残してください。");
	if (!hits.length && other) return column(names, other);
	return hits[0] ?? -1;
}
function columns(row: string[]) {
	const names = row.map((s) => s.normalize("NFKC").replace(/[ \t]|^ご|[（(]円[）)]$/g, ""));
	return {
		date: column(names, /^(利用日(?:\/キャンセル日)?|利用年月日|利用日時)$/, /^(日付|取引日)$/),
		shop: column(
			names,
			/^(利用店名(・商品名)?|利用先|利用店|店名|加盟店名|利用店舗|利用先名称|店舗名)$/,
		),
		price: column(names, /^(利用金額|利用額)$/, /^(金額|利用金額合計)$/),
		id: column(names, /^(取引ID|取引番号|利用明細ID)$/),
	};
}
function day(raw: string) {
	const m = raw
		.normalize("NFKC")
		.match(/^(\d{4})[年/.-](\d{1,2})[月/.-](\d{1,2})日?(?: \d{1,2}:\d{2}(?::\d{2})?)?$/);
	if (!m) throw new CardCsvError("日付は西暦の年月日で指定してください。");
	const result = [m[1], m[2]?.padStart(2, "0"), m[3]?.padStart(2, "0")].join("-");
	const t = Date.parse(result);
	if (!Number.isFinite(t) || !new Date(t).toISOString().startsWith(result))
		throw new CardCsvError("利用日を確認してください。");
	return result;
}
function money(raw: string) {
	const text = raw
		.normalize("NFKC")
		.replace(/[¥￥円\s]/g, "")
		.replace(/^[−▲△]/, "-");
	const n = amount(text.replace(/^-/, ""));
	if (!n || n > 1000000000) throw new CardCsvError("利用金額が範囲外です。");
	return text.startsWith("-") ? -n : n;
}
const paypayHeader =
	"利用日/キャンセル日,利用店名・商品名,利用者,決済方法,支払区分,利用金額,手数料,支払総額,当月支払金額,翌月以降繰越金額,調整額,当月お支払日";
function parseCard(text: string) {
	const rows = split(
		text
			.replace(/^\uFEFF/, "")
			.replace(/\r\n?/g, "\n")
			.concat("\n"),
	);
	const start = rows.findIndex((r) => {
		const c = columns(r);
		return Math.min(c.date, c.shop, c.price) >= 0;
	});
	const header = rows[start];
	if (!header) throw new CardCsvError("CSVの見出しに利用日・利用店名・利用金額の3列が必要です。");
	const c = columns(header);
	const result = rows.slice(start + 1).map((r, index) => {
		if (r.length !== header.length) throw new CardCsvError("CSVの列数が見出しと一致しません。");
		const shop = r[c.shop]?.replace(/\s+/g, " ").trim();
		if (!shop || shop.length > 80) throw new CardCsvError("利用先は1〜80文字で指定してください。");
		return { shop, day: day(r[c.date] ?? ""), yen: money(r[c.price] ?? ""), id: r[c.id], index };
	});
	const paypay = header.join(",").normalize("NFKC") === paypayHeader;
	return { result, paypay };
}
export function purchases(text: string, month?: string) {
	const { result, paypay } = parseCard(text);
	const selected = month === undefined ? result : result.filter((r) => r.day.slice(0, 7) === month);
	if (!selected.length || selected.length > 1000)
		throw new CardCsvError(
			month === undefined
				? "利用明細は1〜1,000件にしてください。"
				: "選択月の利用件数が1〜1,000件のCSVを選んでください。",
		);
	return { selected, skipped: result.length - selected.length, paypay };
}
export function preview(current: Preview[], incoming: Row[]) {
	const known = new Map(current.map((r) => [r.key, r]));
	const signature = (r: Row) => [r.day, r.yen, r.shop.normalize("NFKC")].join("/");
	const pair = (r: Row) => [r.day, r.yen].join("/");
	const seen = new Set(current.map(pair));
	const rows = [...current];
	for (const r of incoming) {
		const old = known.get(r.key);
		if (old) {
			if (signature(r) !== signature(old))
				throw new CardCsvError("同じ取引IDに異なる明細があります。取込内容を確認してください。");
			continue;
		}
		const duplicate = seen.has(pair(r));
		const next = { ...r, duplicate, include: !duplicate };
		known.set(r.key, next);
		seen.add(pair(r));
		rows.push(next);
	}
	if (rows.length > 1000) throw new CardCsvError("ひと月の明細は1,000件までです。");
	return rows;
}
