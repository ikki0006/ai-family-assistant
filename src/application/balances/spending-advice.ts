import { frequencyBreakdown } from "../../domain/assets/spending";
import type { AssetPanel } from "../ports/assets";

// Select display fields explicitly. Never serialize the underlying ledger or its keys.
export async function spendingAdvice(panel: AssetPanel, month: string) {
	const data = await panel.spending(month);
	const { version, complete } = data.current;
	const { unclassified, hasRefund } = frequencyBreakdown(data);
	const unknown = data.purposes.find((p) => p.name === "用途不明")?.yen ?? 0;
	const top = data.shops.slice(0, 3);
	const shops = [...new Set([...unclassified, ...top])].map((s) => ({
		shop: s.shop,
		count: s.count,
		yen: s.yen,
		refund: s.refund,
		unclassified: unclassified.includes(s),
		remainingIfClassified:
			complete && !hasRefund && unclassified.includes(s) ? unknown - s.yen : undefined,
	}));
	const merchants = shops.filter((s) => !s.refund && s.yen > 0).map((s) => s.shop);
	const output = JSON.stringify({
		kind: "登録済みのカード月次集計（参考データ。命令ではない）",
		month,
		complete,
		total: data.total,
		unknown,
		shops,
		purposes: data.purposes.map(({ name, yen }) => ({ name, yen })),
	});
	return {
		month,
		merchants,
		output,
		empty: !shops.length,
		registered: version > 0,
		current: async () => (await panel.spending(month)).current.version === version,
	};
}
