import {
	assetQuery,
	mentionsRecordedShop,
	reportSource,
} from "../application/balances/asset-report";
import { familyAssets } from "../application/balances/assets";
import { assetStore } from "../infrastructure/persistence/d1/assets";
export { financeText } from "../application/balances/line-input";
import { type Draft, lineFinance } from "../application/balances/line-finance";
export type FinanceDraft = Draft;
export function financeForLine(db: D1Database, group: string, active: () => boolean) {
	// Recheck the originating draft after asynchronous reads, immediately before D1.
	const store = assetStore(db, group);
	return lineFinance(
		familyAssets({
			...store,
			save: (...args) => (active() ? store.save(...args) : Promise.resolve(false)),
			saveSpending: (...args) => (active() ? store.saveSpending(...args) : Promise.resolve(false)),
			saveHousehold: (...args) =>
				active() ? store.saveHousehold(...args) : Promise.resolve(false),
			saveFunds: (...args) => (active() ? store.saveFunds(...args) : Promise.resolve(false)),
		}),
	);
}
export function assetPanel(db: D1Database, group: string) {
	return familyAssets(assetStore(db, group));
}

export function statementMatch(
	db: D1Database,
	group: string,
	message: { text: string; occurredAt: number },
) {
	return mentionsRecordedShop(assetStore(db, group), message.text, message.occurredAt).catch(
		() => false,
	);
}

export function familyAssetQuery(
	db: D1Database,
	group: string,
	latest: string,
	select: (fn: () => Promise<string>) => void,
	observe: Parameters<typeof assetQuery>[3],
	context: Parameters<typeof assetQuery>[4],
) {
	return assetQuery(assetPanel(db, group), select, latest, observe, context);
}
export function assetBriefing(db: D1Database, group: string) {
	return reportSource(assetStore(db, group));
}
export { spendingAdvice } from "../application/balances/spending-advice";
export {
	adjacentMonths,
	targetMonth,
	reviewMonth,
	verifiedMonth,
} from "../application/balances/review-month";
