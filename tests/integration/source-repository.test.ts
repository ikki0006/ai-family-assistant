import { expect, it, vi } from "vitest";
import { createSourceRepository } from "../../src/infrastructure/github/source-repository";
const revision = "a".repeat(40);
const path = "src/application/prompts/reminders.ts";
const root = "https://api.github.com/repos/ikki0006/ai-family-assistant/";
it("uses fixed read-only endpoints and pins file reads to the resolved commit in Workers", async () => {
	const requests: Request[] = [];
	const fetcher: typeof fetch = async (url, init) => {
		const request = new Request(url, init);
		requests.push(request);
		if (request.url.endsWith("git/ref/heads/main"))
			return Response.json({ object: { type: "commit", sha: revision } });
		if (request.url.includes("git/trees/"))
			return Response.json({
				tree: [
					{ path, mode: "100644", type: "blob", size: 18 },
					{ path: ".dev.vars", mode: "100644", type: "blob", size: 18 },
					{ path: "src/link.ts", mode: "120000", type: "blob" },
				],
			});
		return new Response("source text");
	};
	const repository = createSourceRepository(fetcher);
	expect(await repository.manifest()).toEqual({ revision, paths: [path] });
	expect(await repository.read(revision, [path])).toEqual([{ path, content: "source text" }]);
	expect(requests[2]?.url).toBe(`${root}contents/${path}?ref=${revision}`);
	for (const request of requests) {
		expect(request.method).toBe("GET");
		expect(request.redirect).toBe("manual");
		expect(request.headers.has("Authorization")).toBe(false);
	}
});
it("rejects paths and revisions before network access", async () => {
	const fetcher = vi.fn();
	const repository = createSourceRepository(fetcher);
	for (const invalid of [
		".dev.vars",
		"src/../secrets.ts",
		"https://other.example/a",
		"src/%2e%2e/file.ts",
	])
		await expect(repository.read(revision, [invalid])).rejects.toThrow();
	await expect(repository.read("main", [path])).rejects.toThrow();
	await expect(repository.read(revision, [path, path])).rejects.toThrow();
	expect(fetcher).not.toHaveBeenCalled();
});
it("rejects redirects, rate limits, oversized content and truncated manifests", async () => {
	for (const status of [302, 403, 429]) {
		const repository = createSourceRepository(async () => new Response("", { status }));
		await expect(repository.manifest()).rejects.toThrow("Repository read failed");
	}
	await expect(
		createSourceRepository(async () => new Response("x".repeat(60_001))).read(revision, [path]),
	).rejects.toThrow("too large");
	let calls = 0;
	await expect(
		createSourceRepository(async () =>
			Response.json(
				calls++ ? { truncated: true, tree: [] } : { object: { type: "commit", sha: revision } },
			),
		).manifest(),
	).rejects.toThrow("Incomplete");
});
it("retries one upstream outage, excludes oversized blobs, and admits ordinary test files", async () => {
	const fetcher = vi
		.fn()
		.mockResolvedValueOnce(new Response("", { status: 503 }))
		.mockResolvedValueOnce(Response.json({ object: { type: "commit", sha: revision } }))
		.mockResolvedValueOnce(
			Response.json({
				tree: [
					{ path: "docs/large.md", mode: "100644", type: "blob", size: 60001 },
					{ path: "tests/unit/review.test.ts", mode: "100644", type: "blob", size: 20 },
				],
			}),
		);
	expect((await createSourceRepository(fetcher).manifest()).paths).toEqual([
		"tests/unit/review.test.ts",
	]);
	expect(fetcher).toHaveBeenCalledTimes(3);
});
it("keeps complete priority files within the shared cap and never retries throttled reads", async () => {
	const fetcher = vi
		.fn()
		.mockResolvedValueOnce(new Response("a".repeat(40000)))
		.mockResolvedValueOnce(new Response("b".repeat(22000)));
	const files = await createSourceRepository(fetcher).read(revision, [
		path,
		"README.md",
		"docs/spec.md",
	]);
	expect(files.map((f) => f.path)).toEqual([path]);
	expect(fetcher).toHaveBeenCalledTimes(2);
	const limited = vi.fn().mockResolvedValueOnce(new Response("", { status: 429 }));
	await expect(createSourceRepository(limited).manifest()).rejects.toMatchObject({
		reason: "limited",
	});
	expect(limited).toHaveBeenCalledOnce();
});
it("reports secondary throttling without retrying it", async () => {
	const fetcher = vi.fn().mockResolvedValueOnce(
		new Response("", {
			status: 403,
			headers: { "retry-after": "60", "x-ratelimit-remaining": "5" },
		}),
	);
	await expect(createSourceRepository(fetcher).manifest()).rejects.toMatchObject({
		reason: "limited",
	});
	expect(fetcher).toHaveBeenCalledOnce();
});

it("uses the deployment inventory without GitHub API quota and never switches revision on failure", async () => {
	const fetcher = vi
		.fn<typeof fetch>()
		.mockResolvedValueOnce(new Response("file"))
		.mockResolvedValueOnce(new Response("", { status: 429 }));
	const repo = createSourceRepository(fetcher, {
		revision,
		paths: [path, ".dev.vars", "docs/unexpected.json"],
	});
	expect(await repo.manifest()).toEqual({ revision, paths: [path] });
	await expect(repo.read("b".repeat(40), [path])).rejects.toThrow();
	await expect(repo.read(revision, ["README.md"])).rejects.toThrow();
	await expect(repo.read(revision, [".dev.vars"])).rejects.toThrow();
	expect(fetcher).not.toHaveBeenCalled();
	expect(await repo.read(revision, [path])).toEqual([{ path, content: "file" }]);
	const call = fetcher.mock.calls[0];
	if (!call) throw Error();
	const req = new Request(...call);
	expect(req.url).toBe(
		`https://raw.githubusercontent.com/ikki0006/ai-family-assistant/${revision}/${path}`,
	);
	expect(req.method).toBe("GET");
	expect(req.redirect).toBe("manual");
	expect(req.headers.has("authorization")).toBe(false);
	await expect(repo.read(revision, [path])).rejects.toMatchObject({ reason: "limited" });
	expect(fetcher).toHaveBeenCalledTimes(2);
});
