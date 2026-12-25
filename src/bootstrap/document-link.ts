import { messageUrls } from "../application/conversation/message-url";
export function documentLink(text: string, resource: string | undefined) {
	const link = documentAddress(text, resource);
	return link === null ? null : link?.key;
}
export function documentAddress(text: string, resource: string | undefined) {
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
	const match = /^#doc-([a-f0-9-]{36})(?:\.(\d+)\.([a-f0-9]{32}))?(?::\d+)?$/.exec(target.hash);
	if (!match?.[1]) return null;
	return {
		key: match[1],
		...(match[2] && match[3] ? { version: Number(match[2]), revision: match[3] } : {}),
	};
}
