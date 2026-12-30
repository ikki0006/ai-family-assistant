export const JST = 9 * 3600000;
export function parseJst(value: unknown): number {
	if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\+09:00$/.test(value))
		throw new Error("Invalid date");
	const at = Date.parse(value);
	if (!Number.isFinite(at) || new Date(at + JST).toISOString().slice(0, 19) !== value.slice(0, 19))
		throw new Error("Invalid date");
	return at;
}
export function formatJst(at: number): string {
	return new Date(at + JST).toISOString().slice(0, 16).replace("T", " ");
}
