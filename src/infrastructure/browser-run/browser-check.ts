import { z } from "zod";
import type { BrowserCheck } from "../../application/ports/browser-check";
import { demo, publicEntries } from "./checks";

// The project's pinned workers-types predates the script() method.
export interface CheckBrowser extends Pick<BrowserRun, "closeSession"> {
	script(
		code: string,
		options: {
			library: "playwright";
			timeout: number;
			keepAlive: number;
			recording: false;
		},
	): Promise<Response>;
}

const stage = z.enum(["login", "homepage", "unavailable"]);
const stages = z.strictObject({ paypay: stage, resona: stage });
const link = z.strictObject({ url: z.url() });

function demoLink(result: unknown, session: string) {
	const { url } = link.parse(result);
	const parsed = new URL(url);
	const wss = parsed.searchParams.get("wss");
	if (
		parsed.origin !== "https://live.browser.run" ||
		parsed.username ||
		parsed.password ||
		parsed.pathname !== "/ui/view" ||
		parsed.hash ||
		parsed.searchParams.size !== 2 ||
		parsed.searchParams.get("mode") !== "tab" ||
		!wss?.startsWith(`live.browser.run/api/devtools/browser/${session}/page/`)
	)
		throw Error("Invalid demo URL");
	return url;
}

const programs = {
	banks: { code: publicEntries, keepAlive: 10000 },
	demo: { code: demo, keepAlive: 60000 },
};

async function readCheck(
	response: Response,
	browser: CheckBrowser,
	mode: keyof typeof programs,
): ReturnType<BrowserCheck> {
	const session = response.headers.get("cf-browser-session-id");
	let interactive = false;
	try {
		if (response.status === 429) return { type: "limited" };
		if (!response.ok || !session) return { type: "failed" };
		const { result } = z
			.object({ success: z.literal(true), result: z.unknown() })
			.parse(await response.json());
		if (mode === "banks") return { type: "banks", ...stages.parse(result) };
		const url = demoLink(result, session);
		// Only the isolated, interactive demo can outlive the request. Idle timeout is 60 s.
		interactive = true;
		return { type: "demo", url };
	} finally {
		if (session && !interactive) await browser.closeSession(session);
	}
}

export function browserCheck(browser: CheckBrowser, limiter: RateLimit): BrowserCheck {
	return async (mode) => {
		try {
			if (!(await limiter.limit({ key: "asset-check" })).success) return { type: "limited" };
			const { code, keepAlive } = programs[mode];
			const response = await browser.script(code, {
				library: "playwright",
				recording: false,
				timeout: 32000,
				keepAlive,
			});
			return await readCheck(response, browser, mode);
		} catch {
			return { type: "failed" };
		}
	};
}
