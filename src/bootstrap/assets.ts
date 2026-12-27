import { assetQuery, reportSource } from "../application/balances/asset-report";
import { familyAssets } from "../application/balances/assets";
import { assetStore } from "../infrastructure/persistence/d1/assets";
export function assetPanel(db: D1Database, group: string) {
	return familyAssets(assetStore(db, group));
}

export function familyAssetQuery(
	db: D1Database,
	group: string,
	select: (fn: () => Promise<string>) => void,
) {
	return assetQuery(assetPanel(db, group), select);
}
export function assetBriefing(db: D1Database, group: string) {
	return reportSource(assetStore(db, group));
}
