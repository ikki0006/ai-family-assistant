import { publicBytes } from "./response";
export async function nerimaTables(
	url: string,
	year: number,
	districts: readonly string[],
	fetcher: typeof fetch = fetch,
) {
	const html = new TextDecoder().decode(await publicBytes(url, "text/html", 200000, fetcher));
	const files = districts.map((code) => `nennmatunensi.files/R${year - 2018}_${code}.pdf`);
	if (
		/訂正|振替|臨時収集/u.test(html) ||
		!html.includes("年末年始は資源回収・ごみ収集をお休みします") ||
		!files.every((f) => html.includes(`href="${f}"`))
	)
		return [];
	const { extractText } = await import("unpdf");
	const tables: string[] = [];
	for (const file of files) {
		const bytes = await publicBytes(new URL(file, url).href, "application/pdf", 400000, fetcher);
		const { text } = await extractText(bytes, { mergePages: true });
		tables.push(text);
	}
	return tables;
}
