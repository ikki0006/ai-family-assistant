import { isAbsolute, relative } from "node:path";

export function biomeErrors(output) {
	const { diagnostics } = JSON.parse(output);
	return diagnostics
		.filter((d) => ["error", "warning"].includes(d.severity))
		.map((d) => {
			const path = d.location.path.file;
			if (!/^(format|organizeImports|lint\/|parse)/.test(d.category))
				throw new Error("Non-code Biome failure");
			return {
				path: isAbsolute(path) ? relative(process.cwd(), path) : path,
				message: `${d.category} at byte ${d.location.span?.[0] ?? 0}: ${d.description}`,
			};
		});
}

export function typeErrors(output) {
	return [...output.matchAll(/^(.+?)\((\d+,\d+)\): error (TS\d+: .+)$/gm)].map(
		([, path, at, message]) => ({
			path,
			message: `${at} ${message}`,
		}),
	);
}

export function validateDiagnostics(items, files) {
	if (!Array.isArray(items) || !items.length || items.length > 10)
		throw new Error("Missing or excessive diagnostics");
	return items.map(({ path, message }) => {
		if (
			!files.some((f) => f.path === path) ||
			typeof message !== "string" ||
			!message.trim() ||
			message.length > 400
		)
			throw new Error("Unexpected validation diagnostic");
		return { path, message };
	});
}
