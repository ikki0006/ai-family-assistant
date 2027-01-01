import { request as send } from "node:http";
import { buffer } from "node:stream/consumers";

function trialSettings(id, kind) {
	return {
		testTimeout: kind === "scenario" ? 480000 : 100000,
		testNamePattern:
			kind === "scenario"
				? `secretary scenario ${id.slice(5)}$`
				: kind === "probe"
					? `secretary probe ${id}$`
					: `conversation trial ${id}$`,
	};
}
export async function runHarness(id, kind, service) {
	const { cloudflareTest } = await import("@cloudflare/vitest-plugin");
	const { startVitest } = await import("vitest/node");
	const ctx = await startVitest(
		"test",
		["tests/integration/tool-turn.test.ts"],
		{
			config: false,
			watch: false,
			silent: true,
			...trialSettings(id, kind),
		},
		{
			plugins: [
				cloudflareTest({
					remoteBindings: false,
					wrangler: { configPath: "./wrangler.jsonc" },
					miniflare: { serviceBindings: { REPLAY_GATEWAY: service } },
				}),
			],
		},
	);
	await ctx.close();
}

// The isolated runner has no account, credential, host network or CI output.
async function relay(request) {
	const body = await request.text();
	const path = new URL(request.url).pathname;
	return new Promise((resolve, reject) => {
		const client = send(
			{ socketPath: "/bridge/gateway", path, method: "POST" },
			async (response) => {
				try {
					const data = await buffer(response);
					resolve(
						new Response(data.length ? data : null, {
							status: response.statusCode,
							headers: { "content-type": "application/json" },
						}),
					);
				} catch (error) {
					reject(error);
				}
			},
		);
		client.on("error", reject);
		client.end(body);
	});
}
if (import.meta.main) await runHarness(process.argv[2], process.argv[3], relay);
