import { personalAssets } from "../application/balances/assets";
import { assetStore } from "../infrastructure/persistence/d1/assets";
export function assetPanel(db: D1Database, group: string) {
	return personalAssets(assetStore(db, group));
}
