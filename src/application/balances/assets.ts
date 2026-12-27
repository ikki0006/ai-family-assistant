import { summarize } from "../../domain/assets/summary";
import { validEntry, validLabel } from "../../domain/assets/value";
import type { AssetPanel, AssetStore } from "../ports/assets";
export function personalAssets(store: AssetStore, clock = Date.now): AssetPanel {
	return {
		async load(owner) {
			const now = new Date(clock()).toISOString();
			const accounts = await store.accounts(owner, now);
			const summary = summarize(accounts, now);
			return {
				summary,
				accounts: accounts.map((a) => ({ ...a, history: a.history.slice(0, 100) })),
			};
		},
		async change(owner, change) {
			if (change.type === "record") {
				const profile = await store.profile(owner, change.id);
				const now = clock();
				if (!profile || !validEntry(change, profile, now)) return "invalid";
				return (await store.save(owner, change, new Date(now).toISOString())) ? "ok" : "conflict";
			}
			if (!validLabel(change.profile)) return "invalid";
			const ok =
				change.type === "create"
					? await store.create(owner, change.id, change.name, change.profile)
					: await store.configure(owner, change, change.profile);
			return ok ? "ok" : "conflict";
		},
	};
}
