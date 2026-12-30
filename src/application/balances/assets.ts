import { fundView } from "../../domain/assets/funds";
import { householdView } from "../../domain/assets/household";
import { planReview, spendingReview } from "../../domain/assets/review";
import { shiftMonth, spendingView, validSpending } from "../../domain/assets/spending";
import { type AssetSettings, goalProgress, summarize } from "../../domain/assets/summary";
import { type Account, type Entry, validEntry, validLabel } from "../../domain/assets/value";
import type { AssetPanel, AssetStore } from "../ports/assets";
import { editFund } from "./funds";

export async function portfolio(store: AssetStore, at: number, settings: AssetSettings) {
	const now = new Date(at).toISOString();
	const accounts = await store.accounts(now);
	return summaryFor(accounts, at, settings);
}
function summaryFor(accounts: Account[], at: number, settings: AssetSettings) {
	const summary = summarize(accounts, new Date(at).toISOString());
	return {
		settings,
		progress: goalProgress(settings.goal, summary.trend[0]),
		summary,
		accounts: accounts.map((a) => ({ ...a, history: a.history.slice(0, 100) })),
	};
}
function outcome(ok: boolean) {
	return ok ? ("ok" as const) : ("conflict" as const);
}
async function record(store: AssetStore, change: Entry, now: number) {
	const profile = await store.profile(change.id);
	if (!profile || !validEntry(change, profile, now)) return "invalid" as const;
	return outcome(await store.save(change, new Date(now).toISOString()));
}
export async function reviewFor(store: AssetStore, accounts: Account[], month: string) {
	const [plans, rows] = await Promise.all([store.funds(), store.household()]);
	const funds = fundView(plans, accounts, month);
	const household = householdView(rows, funds, accounts);
	const review = planReview(funds, household) ?? (await cardReview(store, month)).review;
	return { funds, household, review };
}
async function cardReview(store: AssetStore, today: string) {
	const month = shiftMonth(today, -1);
	const totals = await store.spendingSummary(shiftMonth(month, -3), month);
	return {
		complete: totals.length === 4,
		review: spendingReview(month, spendingView(totals, month, today)),
	};
}
export function familyAssets(store: AssetStore, clock = Date.now): AssetPanel {
	return {
		async spending(month) {
			const rows = await store.spending(shiftMonth(month, -3), month);
			return spendingView(rows, month, new Date(clock() + 9 * 3600000).toISOString().slice(0, 7));
		},
		async saveSpending(value) {
			if (!validSpending(value, new Date(clock() + 9 * 3600000).toISOString().slice(0, 10)))
				return "invalid";
			return outcome(await store.saveSpending(value));
		},
		cardReview() {
			return cardReview(store, new Date(clock() + 32400000).toISOString().slice(0, 7));
		},
		async web() {
			const now = clock();
			const [accounts, settings] = await Promise.all([
				store.accounts(new Date(now).toISOString()),
				store.settings(),
			]);
			const data = summaryFor(accounts, now, settings);
			return { ...data, ...(await reviewFor(store, accounts, data.summary.trend[0]?.month ?? "")) };
		},
		async load() {
			return portfolio(store, clock(), await store.settings());
		},
		async change(owner, change) {
			if (change.type === "household") {
				if (change.month >= new Date(clock() + 9 * 3600000).toISOString().slice(0, 7))
					return "invalid";
				return outcome(await store.saveHousehold(change));
			}
			if (change.type === "fund") return editFund(store, change, clock());
			if (change.type === "settings") return outcome(await store.saveSettings(change));
			if (change.type === "record") return record(store, change, clock());
			if (!validLabel(change.profile)) return "invalid";
			return outcome(
				change.type === "create"
					? await store.create(owner, change.id, change.name, change.profile)
					: await store.configure(change, change.profile),
			);
		},
	};
}
