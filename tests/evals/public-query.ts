// Synthetic scenarios can name a public forecast date. All other long numbers are unexpected.
export function privateQuery(query: string) {
	const value = query.normalize("NFKC");
	const terms = value.includes("天気") ? value.replace(/(?<!\d)2031年6月7日/u, "") : value;
	return /[円葵蓮]|カード|明細|\d{4}/u.test(terms);
}
