import type { DocumentRef } from "../../domain/jobs/workflow";

import { type Candidate, type Topic, sensitive } from "./suggest";

export function revisionFor(
	topic: Topic,
	docs: { revisionTargets(thread: string, title: string): DocumentRef[] },
) {
	const title = topic.revisionTitle;
	if (topic.reminderAt || topic.preparation || !title) return;
	const rows = docs.revisionTargets(topic.thread, title);
	return rows.length === 1 ? rows[0] : undefined;
}
export function sameRevision(a: DocumentRef, b?: DocumentRef) {
	return (
		!!b &&
		a.key === b.key &&
		a.space === b.space &&
		a.parent === b.parent &&
		a.version === b.version
	);
}

// A complete checklist can only contain a single optional heading and one item per line.
// Narrative edits, duplicate labels and partial documents need interpretation, not set subtraction.
function checklist(text: string) {
	const lines = text
		.normalize("NFKC")
		.split(/\r?\n/u)
		.map((s) => s.trim())
		.filter(Boolean);
	const heading = lines[0]?.startsWith("# ") ? lines.shift() : undefined;
	const items = new Map<string, boolean>();
	for (const line of lines) {
		const row = /^[-*] \[([ xX])\] ([\p{L}\p{N}・ー ()]{1,40})$/u.exec(line);
		const name = row?.[2]?.trim();
		if (!name || items.has(name) || sensitive.test(name)) return;
		items.set(name, row?.[1] !== " ");
	}
	if (items.size) return { heading, items };
}
export function checklistChange(before: string, after: string) {
	const old = checklist(before);
	const latest = checklist(after);
	if (!old || !latest || old.heading !== latest.heading) return;
	const removed = [...old.items.keys()].filter((k) => !latest.items.has(k));
	const added = [...latest.items.keys()].filter((k) => !old.items.has(k) && !latest.items.get(k));
	if (!removed.length && !added.length) return;
	const detail = [
		removed.length ? `${removed.join("・")}は準備リストから外れました。` : "",
		added.length ? `${added.join("・")}が追加されました。` : "",
	].join("");
	if (detail.length <= 240) return detail;
}
export function changedChecklists(
	editions: (DocumentRef & {
		parent: string;
		title: string;
		thread: string;
		before: string;
		after: string;
	})[],
): Candidate[] {
	const results: Candidate[] = [];
	for (const { key, version, parent, space, title, thread, before, after } of editions) {
		if (!space || !title || title.length > 80 || sensitive.test(title)) continue;
		const change = checklistChange(before, after);
		if (!change) continue;
		results.push({
			kind: "revision",
			thread,
			ref: { key, version, parent, space },
			key: `revision:${parent}`,
			text: title,
			summary: `「${title}」の資料が第${version - 1}版から第${version}版に更新されました。
${change}`,
		});
	}
	return results;
}
