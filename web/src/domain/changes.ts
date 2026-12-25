type Change = { kind: "added" | "removed"; text: string; line: number };
function block(lines: string[], kind: Change["kind"], start: number): Change[] {
	return lines.map((text, i) => ({ kind, text, line: start + i + 1 }));
}

// Strip common edges first. Bound memory even for imported or repeatedly appended reports.
export function changes(before: string, after: string): Change[] {
	const a = before.split("\n");
	const b = after.split("\n");
	let start = 0;
	while (start < a.length && a[start] === b[start]) start++;
	while (a.length > start && b.length > start && a.at(-1) === b.at(-1)) {
		a.pop();
		b.pop();
	}
	const left = a.slice(start);
	const right = b.slice(start);
	if (!left.length || !right.length || left.length * right.length > 250000)
		return [...block(left, "removed", start), ...block(right, "added", start)];
	return compare(left, right, start);
}
function compare(left: string[], right: string[], start: number) {
	const at = commonLengths(left, right);
	const result: Change[] = [];
	let i = 0;
	let j = 0;
	while (i < left.length || j < right.length) {
		if (left[i] === right[j]) {
			i++;
			j++;
		} else if (j === right.length || (i < left.length && at(i + 1, j) >= at(i, j + 1))) {
			result.push({ kind: "removed", line: start + i + 1, text: left[i++] ?? "" });
		} else result.push({ kind: "added", line: start + j + 1, text: right[j++] ?? "" });
	}
	return result;
}

function commonLengths(left: string[], right: string[]) {
	const width = right.length + 1;
	const lengths = new Uint32Array((left.length + 1) * width);
	const at = (i: number, j: number) => lengths[i * width + j] ?? 0;
	for (let i = left.length - 1; i >= 0; i--)
		for (let j = right.length - 1; j >= 0; j--)
			lengths[i * width + j] =
				left[i] === right[j] ? 1 + at(i + 1, j + 1) : Math.max(at(i + 1, j), at(i, j + 1));
	return at;
}
