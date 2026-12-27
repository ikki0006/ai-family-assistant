import { manageBalances } from "../application/balances/manage-balances";
import { createBalanceRepository } from "../infrastructure/persistence/d1/balances";
import type { AssetPanel } from "../presentation/router/assets";

export function assetPanel(db: D1Database): AssetPanel {
	const repo = createBalanceRepository(db);
	return {
		async load(owner) {
			const accounts = await manageBalances(repo, owner).listAccounts();
			const until = new Date().toISOString();
			return {
				accounts: await Promise.all(
					accounts.map(async (account) => ({
						id: account.id,
						name: account.display_name,
						history: (
							await repo.history(owner, account.id, "0001-01-01T00:00:00.000Z", until, 100)
						).map((row) => ({ seq: row.sequence, yen: row.balance_yen, at: row.as_of })),
					})),
				),
			};
		},
	};
}
