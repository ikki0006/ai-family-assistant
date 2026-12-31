export type Candidate = {
	id: string;
	label: string;
	version: number;
	collection?: string;
	rank?: number;
};
export type PriorItem = { id: string; version: number; position: number };
function segments(text: string) {
	const lines = text
		.normalize("NFKC")
		.trim()
		.split(/\n/)
		.map((s) => s.trim())
		.filter(Boolean);
	if (lines.length === 1) return lines[0]?.split("、") ?? [];
	const first = lines.findIndex((line) => /^(?:[・*-]|\d+[.)、])/.test(line));
	if (first < 0) return [];
	return lines.slice(first).map((line, i) => {
		const match = /^(?:[・*-]|(\d+)[.)、])\s*(.+)$/.exec(line);
		return !match || (match[1] && Number(match[1]) !== i + 1) ? "" : (match[2] ?? "");
	});
}
// An incomplete correspondence is ambiguous. Never compress a partly
// recognized list or use a mention of a label in prose as an ordinal.
export function displayedOrder(text: string, rows: Candidate[]): PriorItem[] {
	if (!rows.length || rows.length > 100) return [];
	const labels = segments(text);
	if (labels.length < 2 || labels.length > rows.length) return [];
	const found: PriorItem[] = [];
	const owners = new Set<string | undefined>();
	for (const label of labels) {
		const matched = rows.filter((row) => row.label.normalize("NFKC").trim() === label.trim());
		const row = matched[0];
		if (!label || matched.length !== 1 || !row || found.some((r) => r.id === row.id)) return [];
		owners.add(row.collection);
		found.push({ id: row.id, version: row.version, position: found.length + 1 });
	}
	return owners.size === 1 ? found : [];
}
export function positions(prior: PriorItem[], rows: Candidate[]) {
	const current = new Map(rows.map((row, index) => [row.id, { ...row, index }]));
	return prior.map(({ id, position, version }) => {
		const row = current.get(id);
		return row
			? {
					previous: position,
					now: row.rank ?? row.index + 1,
					collection: row.collection,
					changed: row.version !== version,
				}
			: { previous: position, absent: true };
	});
}
