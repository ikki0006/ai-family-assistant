import { type Preferences, type Slot, fresh, slots } from "../../domain/proactive/schedule";
import type { BriefingSettings, Decision, DeliveryLog } from "../ports/briefings";

export interface Delivery {
	trace?: import("../../domain/proactive/schedule").WeatherTrace | undefined;
	subject?: import("../ports/briefings").TopicDelivery | undefined;
	decision?: Decision;
	linked?: boolean | undefined;
	current: () => Promise<boolean>;
	candidate?: () => string | undefined;
	send: (key: string, selected: boolean) => Promise<void>;
}
export type Lock = <T>(fn: () => Promise<T>) => Promise<T>;
export async function deliverBriefings(
	tick: number,
	settings: BriefingSettings,
	log: DeliveryLog,
	locked: Lock,
	prepare: (slot: Slot, p: Preferences) => Promise<Delivery | undefined>,
	clock: () => number = Date.now,
) {
	if (!fresh(tick, clock())) return;
	const p = await settings.load();
	for (const slot of slots(p, tick)) {
		if (!log.available(slot, p, clock())) continue;
		// Take the optional slot synchronously before any model calls. An interrupted
		// draft stays skipped instead of planning a second time on queue replay.
		const release = slot.kind === "extra" ? log.claimExtra?.(slot, clock()) : undefined;
		const draft = await prepare(slot, p);
		await locked(async () => {
			if (!(await valid(settings, p, draft))) return;
			const now = clock();
			release?.();
			if (!stillDue(slot, p, tick, now) || !log.available(slot, p, now)) return;
			try {
				await commit(slot, log, draft, now);
			} finally {
				if (draft?.trace) log.traceWeather?.(slot, draft.trace);
			}
		});
	}
}

function stillDue(slot: Slot, p: Preferences, tick: number, now: number) {
	return (
		fresh(tick, now) && (slot.kind === "extra" || slots(p, now).some((s) => s.key === slot.key))
	);
}

async function valid(settings: BriefingSettings, p: Preferences, draft: Delivery | undefined) {
	if (draft && !(await draft.current())) return false;
	return (await settings.load()).version === p.version;
}

async function commit(slot: Slot, log: DeliveryLog, draft: Delivery | undefined, now: number) {
	const key = draft?.candidate?.();
	const decision = draft?.decision === "selected" && !key ? "stale" : draft?.decision;
	if (draft?.trace?.reason === "selected" && !key) draft.trace.reason = "stale";
	if (!draft || (slot.kind === "extra" && !key))
		return log.skip(slot, now, decision, draft?.linked);
	// After reserving, even an ambiguous LINE failure must not replace the payload on retry.
	if (!log.reserve(slot, now, key, decision, key ? draft.subject : undefined, draft.linked)) return;
	await draft.send(slot.key, !!key);
	log.sent(slot);
}
