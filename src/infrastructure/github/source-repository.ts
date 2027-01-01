import { SourceReadError, type SourceRepository } from "../../application/ports/source-repository";

const ROOT = "https://api.github.com/repos/ikki0006/ai-family-assistant";
const SHA = /^[a-f0-9]{40}$/;
const fileLimit = 60_000;
const permitted = (path: string) =>
	/^(?:src\/(?:[a-z0-9-]+\/)*[a-z0-9-]+|tests\/(?:[a-z0-9-]+\/)*[a-z0-9-]+(?:\.test)?)\.ts$/.test(
		path,
	) ||
	/^docs\/(?:[a-z0-9-]+\/)*[a-z0-9-]+\.md$/.test(path) ||
	path === "README.md";

async function boundedText(response: Response, limit: number): Promise<string> {
	if (!response.ok || !response.body) {
		await response.body?.cancel();
		throw new SourceReadError(
			response.status === 429 ||
				(response.status === 403 &&
					(response.headers.has("retry-after") ||
						response.headers.get("x-ratelimit-remaining") === "0"))
				? "limited"
				: "unavailable",
		);
	}
	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	let text = "";
	let bytes = 0;
	try {
		while (true) {
			const chunk = await reader.read();
			if (chunk.done) break;
			bytes += chunk.value.byteLength;
			if (bytes > limit) throw new SourceReadError("size");
			text += decoder.decode(chunk.value, { stream: true });
		}
		return text + decoder.decode();
	} finally {
		await reader.cancel();
	}
}

type SourceIndex = { revision: string; paths: string[] };
declare const __SOURCE_INDEX__: SourceIndex;
const bundled = typeof __SOURCE_INDEX__ === "undefined" ? undefined : __SOURCE_INDEX__;
function manifest(revision: string, candidates: string[]) {
	const paths = candidates.filter(permitted);
	if (
		!SHA.test(revision) ||
		!paths.length ||
		paths.length > 1000 ||
		new Set(paths).size !== paths.length
	)
		throw Error("Invalid source index");
	return { revision, paths };
}
function matchesIndex(index: SourceIndex | undefined, revision: string, paths: string[]) {
	return (
		!index || (index.revision === revision && paths.every((path) => index.paths.includes(path)))
	);
}
export function createSourceRepository(
	fetcher: typeof fetch = fetch,
	index: SourceIndex | undefined = bundled,
): SourceRepository {
	async function get(path: string, raw: boolean, limit: number) {
		const signal = AbortSignal.timeout(8000);
		const request = () =>
			fetcher(
				index
					? `https://raw.githubusercontent.com/ikki0006/ai-family-assistant/${index.revision}/${path}`
					: `${ROOT}/${path}`,
				{
					method: "GET",
					redirect: "manual",
					headers: {
						Accept: raw ? "application/vnd.github.raw+json" : "application/vnd.github+json",
						"User-Agent": "ai-family-assistant",
						"X-GitHub-Api-Version": "2022-11-28",
					},
					signal,
				},
			);
		let response = await request();
		if (
			[502, 503, 504].includes(response.status) &&
			!response.headers.has("retry-after") &&
			!signal.aborted
		) {
			await response.body?.cancel();
			response = await request();
		}
		return boundedText(response, limit);
	}
	return {
		async manifest() {
			// Only the unbundled development server needs to discover main at runtime.
			if (index) return manifest(index.revision, index.paths);
			const commit = JSON.parse(await get("git/ref/heads/main", false, 4096)).object;
			if (commit?.type !== "commit" || typeof commit.sha !== "string" || !SHA.test(commit.sha))
				throw new Error("Invalid repository revision");
			const tree = JSON.parse(await get(`git/trees/${commit.sha}?recursive=1`, false, 500_000));
			if (tree.truncated || !Array.isArray(tree.tree))
				throw new Error("Incomplete repository tree");
			const paths: string[] = tree.tree
				.filter(
					(entry: { type: string; mode: string; path: string; size: number }) =>
						entry.type === "blob" &&
						entry.mode === "100644" &&
						Number.isSafeInteger(entry.size) &&
						entry.size > 0 &&
						entry.size <= fileLimit &&
						typeof entry.path === "string",
				)
				.map((entry: { path: string }) => entry.path);
			return manifest(commit.sha, paths);
		},
		async read(revision, paths) {
			if (
				!SHA.test(revision) ||
				!matchesIndex(index, revision, paths) ||
				paths.length < 1 ||
				paths.length > 4 ||
				new Set(paths).size !== paths.length ||
				paths.some((path) => !permitted(path))
			)
				throw new Error("Invalid repository selection");
			const files = [];
			let size = 0;
			for (const path of paths) {
				const content = await get(
					index ? path : `contents/${path}?ref=${revision}`,
					true,
					fileLimit,
				);
				if (!content.trim()) throw new SourceReadError("unavailable");
				if (size + content.length > fileLimit) break;
				size += content.length;
				files.push({ path, content });
			}
			return files;
		},
	};
}
