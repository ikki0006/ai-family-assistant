import { fundView, progress } from "../../domain/assets/funds";
import { householdView } from "../../domain/assets/household";
import { planReview, spendingReview } from "../../domain/assets/review";
import { shiftMonth, spendingView, validSpending } from "../../domain/assets/spending";
import { comparedPeriod } from "../../domain/assets/statement-comparison";
import { type AssetSettings, goalProgress, summarize } from "../../domain/assets/summary";
import { type Account, type Entry, validEntry, validLabel } from "../../domain/assets/value";
import type { AssetPanel, AssetStore, CardReview } from "../ports/assets";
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
async function planFor(store: AssetStore, accounts: Account[], month: string) {
	const [plans, rows] = await Promise.all([store.funds(), store.household(shiftMonth(month, -1))]);
	const funds = fundView(plans, accounts, month);
	return { funds, household: householdView(rows, funds, accounts) };
}
export async function reviewFor(
	store: AssetStore,
	accounts: Account[],
	month: string,
	cards?: CardReview,
) {
	const { funds, household } = await planFor(store, accounts, month);
	const review =
		planReview(funds, household) ??
		spendingReview(shiftMonth(month, -1), cards ?? (await cardReview(store, month, "comparison")));
	return { funds, household, review };
}
async function cardReview(
	store: AssetStore,
	today: string,
	scope: "comparison" | "available",
	month = shiftMonth(today, -1),
) {
	const totals = await store.spendingSummary(shiftMonth(month, -3), month, scope);
	const cards = spendingView(totals, month, today, await store.purposeRules?.());
	if (scope === "comparison" || cards.current.source) return cards;
	return {
		...cards,
		nearbyMonths: [
			...new Set(totals.filter((r) => r.month !== month && r.totals.length).map((r) => r.month)),
		]
			.sort()
			.reverse(),
	};
}
export function familyAssets(store: AssetStore, clock = Date.now): AssetPanel {
	return {
		async allocations() {
			const { goals } = await store.funds();
			return goals
				.filter((g) => !g.closed)
				.map((g) => ({
					name: g.name,
					confirmed: g.confirmed,
					held: progress(g, g.confirmed).held,
				}));
		},
		async spendingPeriod(months) {
			const first = months[0];
			const last = months.at(-1);
			if (
				!first ||
				!last ||
				months.length > 12 ||
				months.some((m, i) => m !== shiftMonth(first, i))
			)
				throw Error("Invalid period");
			const rows = await store.spendingSummary(first, last, "available");
			const rules = await store.purposeRules?.();
			const now = new Date(clock() + 32400000).toISOString().slice(0, 7);
			return months.map((month) => spendingView(rows, month, now, rules));
		},
		async spending(month, cardId, observedAt) {
			const rows = await store.spending(shiftMonth(month, -3), month);
			const selected = cardId ? rows.filter((r) => r.cardId === cardId) : rows;
			const now = clock();
			const today = new Date(now + 32400000).toISOString().slice(0, 10);
			const view = spendingView(selected, month, today.slice(0, 7), await store.purposeRules?.());
			const cutoff = reviewCutoff(month, now, observedAt);
			return cutoff
				? { ...view, comparison: comparedPeriod(selected, month, today, cutoff) }
				: view;
		},
		async saveSpending(value) {
			if (!validSpending(value, new Date(clock() + 9 * 3600000).toISOString().slice(0, 10)))
				return "invalid";
			return outcome(await store.saveSpending(value));
		},
		async planning() {
			const now = clock();
			const accounts = await store.accounts(new Date(now).toISOString(), "monthly");
			const plan = await planFor(
				store,
				accounts,
				new Date(now + 32400000).toISOString().slice(0, 7),
			);
			return { ...plan, accounts: accounts.map((a) => ({ ...a, history: a.history.slice(0, 1) })) };
		},
		async review() {
			const now = clock();
			return reviewFor(
				store,
				await store.accounts(new Date(now).toISOString(), "monthly"),
				new Date(now + 32400000).toISOString().slice(0, 7),
			);
		},
		async monthlyReview(target, observedAt) {
			const now = clock();
			const month = new Date(now + 32400000).toISOString().slice(0, 7);
			const [accounts, cards] = await Promise.all([
				store.accounts(new Date(now).toISOString(), "monthly"),
				cardReview(store, month, "available", target),
			]);
			const comparison = await compareTransactions(store, cards, now, observedAt);
			return {
				...(await reviewFor(store, accounts, month, cards)),
				cards: comparison ? { ...cards, comparison } : cards,
			};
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
				const current = new Date(clock() + 9 * 3600000).toISOString().slice(0, 7);
				if (change.month >= current) return "invalid";
				return outcome(await store.saveHousehold(change, shiftMonth(current, -1)));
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

function reviewCutoff(month: string, now: number, observedAt?: number) {
	const origin =
		observedAt && observedAt < now
			? new Date(observedAt + 32400000).toISOString().slice(0, 10)
			: undefined;
	return origin?.startsWith(month) ? Number(origin.slice(-2)) : undefined;
}

async function compareTransactions(
	store: AssetStore,
	cards: CardReview,
	now: number,
	observedAt?: number,
) {
	const { month, source, complete } = cards.current;
	const cutoff = reviewCutoff(month, now, observedAt);
	if (!source || (complete && !cutoff && !cards.shops.some((s) => s.refund))) return;
	const rows = await store.spending(shiftMonth(month, -1), month);
	const today = new Date(now + 32400000).toISOString().slice(0, 10);
	const snapshot = spendingView(rows, month, today.slice(0, 7));
	const shape = (view: Pick<CardReview, "current" | "shops"> | typeof snapshot) =>
		JSON.stringify([
			view.current.source,
			view.current.complete,
			view.shops.map((r) => [r.shop, r.count, r.yen, r.refund]),
		]);
	if (shape(cards) !== shape(snapshot)) throw Error("Statement changed during review");
	return comparedPeriod(rows, month, today, cutoff);
}
