import { messageUrls } from "../application/conversation/message-url";
export function documentLink(text: string, resource: string | undefined) {
	const links = messageUrls(text).filter((url) => url.includes("#doc-"));
	if (!links.length) return;
	const [url] = links;
	if (
		links.length !== 1 ||
		!url ||
		!resource?.startsWith("https://") ||
		!URL.canParse(resource) ||
		!URL.canParse(url)
	)
		return null;
	const target = new URL(url);
	if (
		target.origin !== new URL(resource).origin ||
		target.pathname !== "/app/" ||
		target.searchParams.get("view") !== "jobs"
	)
		return null;
	return /^#doc-([a-f0-9-]{36})(?:\.\d+\.[a-f0-9]{32})?(?::\d+)?$/.exec(target.hash)?.[1] ?? null;
}
