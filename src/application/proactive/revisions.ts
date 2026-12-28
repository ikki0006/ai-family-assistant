import type { DocumentRef } from "../../domain/jobs/workflow";

import type { Topic } from "./suggest";

export function revisionFor(
	topic: Topic,
	docs: { revisionTargets(thread: string, title: string): DocumentRef[] },
) {
	if (
		topic.reminderAt ||
		topic.preparation ||
		!/(?:資料|表|計画書).*(?:更新|改訂|修正|追記|見直)/u.test(topic.action)
	)
		return;
	const matches = [...topic.action.matchAll(/「([^「」]+)」/g)];
	const title = matches[0]?.[1];
	if (!title || matches.length !== 1) return;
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
