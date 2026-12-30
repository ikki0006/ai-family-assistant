import { purchases } from "../application/spending";
async function hash(text: string) {
	const value = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
	return Array.from(new Uint8Array(value), (n) => n.toString(16).padStart(2, "0")).join("");
}
export async function cardCsv(
	file: { size: number; arrayBuffer(): Promise<ArrayBuffer> },
	month: string,
) {
	if (file.size > 2_000_000) throw Error("2MB以内のCSVを選んでください。");
	const bytes = await file.arrayBuffer();
	let text: string;
	try {
		text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
	} catch {
		text = new TextDecoder("shift_jis", { fatal: true }).decode(bytes);
	}
	const { selected, skipped } = purchases(text, month);
	const fingerprint = await hash(text);
	const rows = await Promise.all(
		selected.map(async (r) => ({
			day: r.day,
			shop: r.shop,
			yen: r.yen,
			key: await hash(r.id ? `id:${r.id}` : `${fingerprint}:${r.index}`),
		})),
	);
	return { rows, skipped };
}
