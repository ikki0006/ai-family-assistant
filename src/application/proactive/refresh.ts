import type { CheckState, PublicChecks } from "../ports/public-checks";
export type Opportunity = {
	scope: string;
	window: string;
	until: number;
	retryUnpublished?: boolean;
	recoveryAfter?: number;
};
export function evidence(state: CheckState | null, scope: string, now: number) {
	if (
		state?.scope === scope &&
		state.evidence &&
		state.evidence.checked <= now &&
		now < state.evidence.expires
	)
		return state.evidence;
}
export function due(state: CheckState | null, op: Opportunity, now: number) {
	if (now >= op.until) return false;
	if (!state || state.scope !== op.scope) return true;
	if (state.status === "active" && now < state.next) return false;
	if (state.window !== op.window) return true;
	// A later opportunity may recover a missed forecast, once per publication.
	if (op.recoveryAfter && state.status !== "ready" && state.attempts === 2)
		return now >= state.next + op.recoveryAfter;
	return (
		(state.status === "active" ||
			(op.recoveryAfter !== undefined && state.status === "stale") ||
			state.status === "failed" ||
			(op.retryUnpublished === true && state.status === "unpublished")) &&
		state.attempts < 2 &&
		now >= state.next
	);
}
// One row per family and source. The revision fences out a late worker after lease expiry.
export async function refresh(
	store: PublicChecks,
	op: Opportunity,
	read: () => Promise<{ expires: number; value: unknown } | null>,
	current: () => Promise<boolean>,
	clock: () => number = Date.now,
) {
	const old = await store.load();
	if (!due(old, op, clock())) return "skipped";
	if (!(await current().catch(() => false))) return "stale";
	const start = clock();
	if (!due(old, op, start)) return "skipped";
	const revision = old?.revision ?? 0;
	const prior = evidence(old, op.scope, start);
	const claim: CheckState = {
		scope: op.scope,
		window: op.window,
		revision: revision + 1,
		attempts: old?.scope === op.scope && old.window === op.window ? old.attempts + 1 : 1,
		next: Math.min(start + 60_000, op.until),
		status: "active",
		...(prior ? { evidence: prior } : {}),
	};
	if (!(await store.replace(revision, claim))) return "skipped";
	const result = await read().catch(() => undefined);
	const allowed = await current().catch(() => false);
	const now = clock();
	const next = finish(claim, result, allowed, now);
	if (!(await store.replace(claim.revision, next))) return "stale";
	return next.status;
}
function finish(
	claim: CheckState,
	result: { expires: number; value: unknown } | null | undefined,
	allowed: boolean,
	now: number,
): CheckState {
	const row = { ...claim, revision: claim.revision + 1 };
	if (!allowed || now >= claim.next) return { ...row, status: "stale" };
	if (result === undefined) return { ...row, status: "failed", next: now + 5 * 60_000 };
	if (!result) {
		const { evidence: _old, ...rest } = row;
		return { ...rest, status: "unpublished", next: now + 5 * 60_000 };
	}
	if (!Number.isSafeInteger(result.expires) || result.expires <= now)
		return { ...row, status: "stale" };
	return { ...row, status: "ready", evidence: { ...result, checked: now, revision: row.revision } };
}
