export type ReleaseStats = {
	release: string;
	evaluated: number;
	missed: number;
	pending: number;
	unknown: number;
	confirmations: number;
	dismissed: number;
	calls: number;
	priced: number;
	nanoUsd: number;
	unmetered: number;
};

export type ReleaseSample = ReleaseStats & { first: number; last: number; comparable: number };
const minimum = 10;

function comparison(
	current?: ReleaseSample,
	previous?: ReleaseSample,
): "waiting" | "changed" | "overlap" | "small" | "incomplete" | "comparable" {
	if (!current || !previous) return "waiting";
	if (!current.comparable || !previous.comparable) return "changed";
	if (previous.last >= current.first) return "overlap";
	if (current.evaluated < minimum || previous.evaluated < minimum) return "small";
	if (current.unknown || previous.unknown || current.pending || previous.pending)
		return "incomplete";
	return "comparable";
}

function summary(row: ReleaseSample): ReleaseStats {
	const { first, last, comparable, ...stats } = row;
	return stats;
}

export function compareReleases(active: string, rows: ReleaseSample[]) {
	const current = rows.find((row) => row.release === active);
	const others = rows.filter((row) => row.release !== active).sort((a, b) => b.last - a.last);
	const previous = others[0];
	return {
		active,
		minimum,
		current: current ? summary(current) : null,
		previous: previous ? summary(previous) : null,
		status: comparison(current, previous),
	};
}

export type ReleaseComparison = ReturnType<typeof compareReleases>;
