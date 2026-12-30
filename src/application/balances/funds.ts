import { type FundEdit, revise } from "../../domain/assets/funds";
import type { AssetStore } from "../ports/assets";

export async function editFund(store: AssetStore, edit: FundEdit, now: number) {
	const state = await store.funds();
	const month = new Date(now + 9 * 3600000).toISOString().slice(0, 7);
	if (state.version !== edit.version || month !== edit.asOf) return "conflict";
	const accounts = await store.accounts(new Date(now).toISOString());
	const touched = new Set(
		[edit.goal, ...(edit.others ?? [])].flatMap((g) =>
			[...g.shares, ...(state.goals.find((f) => f.id === g.id)?.shares ?? [])].map((s) => s.id),
		),
	);
	const checks = edit.targets.filter((t) => touched.has(t.id));
	if (new Set(checks.map((t) => t.id)).size !== touched.size) return "conflict";
	if (
		checks.some(
			(t) => !accounts.some((a) => a.id === t.id && a.version === t.version && a.head === t.head),
		)
	)
		return "conflict";
	const goals = revise(state, edit, accounts);
	if (!goals) return "invalid";
	return (await store.saveFunds({ version: edit.version, goals }, checks)) ? "ok" : "conflict";
}
