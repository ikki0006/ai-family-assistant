import type { Diagnostics } from "../../application/ports/diagnostics";

const backoff = [1000, 3000];
const temporary = new Set([429, 502, 503, 504]);

function suggestedWait(response: Response, now: number) {
	const value = response.headers.get("Retry-After")?.trim();
	if (!value) return 0;
	if (/^\d+$/.test(value)) return Number(value) * 1000;
	const when = Date.parse(value);
	return Number.isFinite(when) ? Math.max(0, when - now) : Number.POSITIVE_INFINITY;
}

async function backOff(response: Response, signal: AbortSignal, until: number, attempt: number) {
	const delay = backoff[attempt];
	if (!delay || signal.aborted) return false;
	const now = Date.now();
	const wait = Math.max(delay, suggestedWait(response, now));
	if (wait > 5000 || now + wait + 500 > until) return false;
	await new Promise((resolve) => setTimeout(resolve, wait));
	return !signal.aborted && Date.now() + 500 <= until;
}

// Repeat a rejected HTTP request only. Never replay tools or a whole turn.
export async function infer(
	usage: Diagnostics["usage"],
	signal: AbortSignal,
	deadline: number,
	send: () => Promise<Response>,
) {
	let retried = false;
	for (;;) {
		if (usage) usage.calls++;
		const response = await send();
		if (response.ok && retried && usage) usage.recovered++;
		if (!usage || !temporary.has(response.status)) return response;
		const attempt = usage.retries;
		if (!(await backOff(response, signal, Math.min(deadline, usage.retryUntil), attempt)))
			return response;
		if (usage.retries !== attempt) return response;
		void response.body?.cancel().catch(() => {});
		usage.retries++;
		retried = true;
	}
}
