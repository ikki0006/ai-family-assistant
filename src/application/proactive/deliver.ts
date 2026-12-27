import { type Preferences, type Slot, fresh, slots } from "../../domain/proactive/schedule";
import type { BriefingSettings, DeliveryLog } from "../ports/briefings";

export interface Delivery {
	current: () => Promise<boolean>;
	candidate?: string;
	send: (key: string) => Promise<void>;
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
		const draft = await prepare(slot, p);
		await locked(async () => {
			if (!(await valid(settings, p, draft))) return;
			const now = clock();
			if (!stillDue(slot, p, tick, now) || !log.available(slot, p, now)) return;
			if (!draft) return log.skip(slot, now);
			// Once LINE may have received a push, never replace its content on queue redelivery.
			if (!log.reserve(slot, now, draft.candidate)) return;
			await draft.send(slot.key);
			log.sent(slot);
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
