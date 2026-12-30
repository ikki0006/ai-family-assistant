export async function publicBytes(
	url: string,
	type: string,
	limit: number,
	fetcher: typeof fetch = fetch,
) {
	const response = await fetcher(url, { redirect: "error", signal: AbortSignal.timeout(9000) });
	if (
		!response.ok ||
		response.headers.get("content-type")?.split(";")[0] !== type ||
		!response.body
	)
		throw Error("Invalid public response");
	const reader = response.body.getReader();
	const buffer = new Uint8Array(limit);
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) return buffer.slice(0, size);
		if (value.length + size > limit) {
			await reader.cancel();
			throw Error("Public response too large");
		}
		buffer.set(value, size);
		size += value.length;
	}
}
