import { z } from "zod";
import { decode, readCard } from "../../../shared/card-file";
import type { TextGenerator } from "../../application/ports/text-generator";
import { base64, lineBytes } from "./image-content";
const scan = z.strictObject({
	statement: z.literal(true),
	card: z
		.string()
		.trim()
		.max(40)
		.refine((s) => !/[\p{Cc}\p{Cf}]|\d|https?:/u.test(s)),
	complete: z.literal(true),
	rows: z
		.array(
			z.strictObject({
				day: z.iso.date(),
				shop: z
					.string()
					.trim()
					.min(1)
					.max(80)
					.refine((s) => !/[\r\n]|(?:\d[ -]?){12}|https?:/i.test(s)),
				yen: z
					.int()
					.min(-1000000000)
					.max(1000000000)
					.refine((n) => n !== 0),
			}),
		)
		.min(1)
		.max(20),
});
async function pdf(token: string, id: string) {
	const { bytes } = await lineBytes(
		id,
		token,
		fetch,
		6000000,
		(m) => m === "application/pdf" || m === "application/octet-stream",
	);
	if (String.fromCharCode(...bytes.subarray(0, 5)) !== "%PDF-") throw Error("Invalid PDF");
	return { mimeType: "application/pdf" as const, data: base64(bytes) };
}
export async function readStatement(
	token: string,
	id: string,
	kind: "csv" | "pdf",
	generator: () => TextGenerator,
	system: string,
) {
	if (kind === "csv") {
		const { bytes } = await lineBytes(id, token, fetch, 2000000, () => true);
		const text = await decode({
			size: bytes.length,
			arrayBuffer: async () => bytes.slice().buffer,
		});
		const { rows, paypay } = await readCard(text);
		return {
			rows,
			card:
				paypay || /^(?:発行会社|カード名称|カード名),"?PayPayカード"?\s*$/im.test(text)
					? "PayPayカード"
					: "",
		};
	}
	const image = await pdf(token, id);
	const answer = await generator().generate({
		system,
		messages: [{ role: "user", content: "添付の利用明細を転記", image }],
	});
	return statementResult(answer);
}
export async function statementResult(answer: string) {
	const json: unknown = JSON.parse(answer.trim().replace(/^```(?:json)?\s*|\s*```$/g, ""));
	if (z.strictObject({ statement: z.literal(false) }).safeParse(json).success) return null;
	const data = scan.parse(json);
	const csv = data.rows
		.map((r) => `${r.day},"${r.shop.replaceAll('"', '""')}",${r.yen}`)
		.join("\n");
	return { rows: (await readCard(`利用日,利用店名,利用金額\n${csv}`)).rows, card: data.card };
}
