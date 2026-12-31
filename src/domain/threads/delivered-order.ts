export type Candidate = { id: string; label: string; version: number };
export type PriorItem = { id: string; position: number; version: number };
// Only a complete, unique correspondence between the displayed list and a
// single inventory is safe for ordinal references. Preserve display order.
export function displayedOrder(text: string, rows: Candidate[]): PriorItem[] {
	if (!rows.length || rows.length > 100) return [];
	const matches = rows
		.map((row) => ({ ...row, start: text.indexOf(row.label) }))
		.filter((row) => row.label && row.start >= 0)
		.sort((a, b) => a.start - b.start);
	if (
		matches.some(
			({ label, start }, i) =>
				text.lastIndexOf(label) !== start ||
				start + label.length > (matches[i + 1]?.start ?? text.length),
		)
	)
		return [];
	return matches.map(({ id, version }, i) => ({ id, version, position: i + 1 }));
}
export function positions(prior: PriorItem[], rows: Candidate[]) {
	const current = new Map(rows.map((row, index) => [row.id, { ...row, index }]));
	return prior.map(({ id, position, version }) => {
		const row = current.get(id);
		return row
			? { previous: position, now: row.index + 1, changed: row.version !== version }
			: { previous: position, absent: true };
	});
}
