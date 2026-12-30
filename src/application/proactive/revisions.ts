import type { DocumentRef } from "../../domain/jobs/workflow";

import type { Topic } from "./suggest";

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
