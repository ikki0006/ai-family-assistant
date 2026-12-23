import { readFileSync } from "node:fs";

const directory = new URL("../docs/adr/", import.meta.url);
const read = (name) => readFileSync(new URL(name, directory), "utf8");

export function statusOf(body) {
	return /^## Status\n\n(Accepted|Proposed|Deprecated|Superseded)\b/m.exec(body)?.[1];
}

export function currentDecisions(index = read("README.md"), load = read) {
	const section = index.split("## 現在の判断を探す\n")[1]?.split("\n## ")[0];
	const rows = section
		?.split("\n")
		.filter((line) => line.startsWith("|"))
		.slice(2);
	if (!rows?.length) throw new Error("Missing current ADR index");
	const seen = new Set();
	return rows.map((line) => {
		const match =
			/^\| \[(\d{4})\]\((\d{4}-[a-z0-9-]+\.md)\) \| ([a-z0-9-]+(?: [a-z0-9-]+)*) \| ([^|]+) \|$/.exec(
				line,
			);
		if (!match) throw new Error("Invalid current ADR row");
		const [, id, file, terms, summary] = match;
		if (!file.startsWith(id) || seen.has(id) || !summary.trim() || summary.length > 180)
			throw new Error(`Invalid current ADR-${id}`);
		if (statusOf(load(file)) !== "Accepted") throw new Error(`Inactive ADR-${id} in current index`);
		seen.add(id);
		return { id, terms: terms.split(" "), summary };
	});
}

export function decisionContext(paths, decisions = currentDecisions()) {
	const selected = new Map();
	for (const path of paths) {
		const key = `-${path.replace(/[/.]/g, "-")}-`;
		for (const { id, terms, summary } of decisions) {
			if (terms.some((term) => key.includes(`-${term}-`)))
				selected.set(id, `ADR-${id}: ${summary}`);
			if (selected.size === 3) return [...selected.values()];
		}
	}
	return [...selected.values()];
}
