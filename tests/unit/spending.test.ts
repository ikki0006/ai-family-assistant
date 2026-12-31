import { expect, it } from "vitest";
import { preview, purchases } from "../../shared/card";
import { shiftMonth, spendingView } from "../../src/domain/assets/spending";
it("reads quoted Japanese usage dates across statements without guessing malformed rows", () => {
	const header = "ご利用日,ご利用店名・商品名,ご利用金額（円）\r\n";
	const rows = purchases(
		`${header}2025/1/1,"例,店","1,500"\r\n2025/1/5,架空,▲300\n2025/2/1,架空,55`,
		"2025-01",
	);
	expect(rows.skipped).toBe(1);
	expect(rows.selected[0]).toMatchObject({ day: "2025-01-01", shop: "例,店", yen: 1500 });
	expect(rows.selected[1]?.yen).toBe(-300);
	expect(() => purchases(`${header}2025/2/29,架空,1,200`, "2025-02")).toThrow();
	expect(() => purchases(`${header}2025/2/1,"架空,15`, "2025-02")).toThrow();
});
it("recognizes usage and cancellation dates without taking the payment date or billed amount", () => {
	const csv =
		"利用日／キャンセル日,利用店名・商品名,利用金額,当月支払金額,当月お支払日\n2024/2/4,架空,▲600,700,2024/3/4";
	const view = purchases(csv, "2024-02");
	expect(view.selected).toMatchObject([{ day: "2024-02-04", shop: "架空", yen: -600 }]);
	expect(view.paypay).toBe(false);
	expect(() => purchases(csv.replace("当月お支払日", "利用日"), "2024-02")).toThrow(
		"候補の列が複数",
	);
	expect(() => purchases(csv.replace("利用日／キャンセル日", "請求日"), "2024-02")).toThrow(
		"見出し",
	);
});
it("keeps distinct same-day transactions for review and ignores replay", () => {
	const a = { key: "a", day: "2025-01-01", shop: "架空", yen: 500 };
	const rows = preview([], [a, a, { ...a, key: "b" }]);
	expect(rows.map((r) => r.include)).toEqual([true, false]);
	expect(preview(rows, [a])).toEqual(rows);
	expect(() => preview(rows, [{ ...a, yen: 550 }])).toThrow();
});
it("compares four complete consecutive usage months from the same source", () => {
	const month = "2025-01";
	const data = [0, 1, 2, 3].map((i) => ({
		month: shiftMonth(month, -i),
		complete: true,
		version: 1,
		source: "架空",
		entries: Array.from({ length: i ? 1 : 2 }, (_, k) => ({
			day: "",
			shop: "宅配",
			key: String(k),
			yen: 900,
		})),
	}));
	const read = () => spendingView(data, month, "2025-02");
	expect(read().suggestion).toMatchObject({ count: 2, average: 900, frequency: 1 });
	const previous = data[1];
	if (!previous) throw Error();
	previous.complete = false;
	expect(read().previous).toBeNull();
	previous.complete = true;
	previous.source = "他";
	expect(read().suggestion).toBeNull();
	previous.source = "架空";
	previous.entries.push({ day: "", key: "r", shop: "宅配", yen: -100 });
	expect(read().suggestion).toBeNull();
});
it("prefers usage over billing columns and flags overlapping amounts even with changed spelling", () => {
	const text = "日付,利用日,利用先,金額,利用金額\n2025/2/3,2025/1/4,例,10,100";
	expect(purchases(text, "2025-01").selected[0]).toMatchObject({ day: "2025-01-04", yen: 100 });
	expect(() => purchases(text.replace("日付", "利用日"), "2025-01")).toThrow();
	const row = { day: "2025-01-04", shop: "例", key: "a", yen: 100 };
	expect(preview([], [row, { ...row, key: "b", shop: "例別名" }])[1]?.duplicate).toBe(true);
});

it("ranks meaningful increases, including flat-frequency price jumps, and respects feedback", () => {
	const month = "2025-06";
	const data = [0, 1, 2, 3].map((i) => ({
		month: shiftMonth(month, -i),
		version: 1,
		complete: true,
		source: i ? "PayPay" : "PayPayカード",
		entries: [
			{ key: "a", day: "", shop: "月額", yen: i ? 980 : 9800, necessary: false },
			{ key: "b", day: "", shop: "外食", yen: i ? 5000 + i : 12000 },
			{ key: "c", day: "", shop: "軽微", yen: i ? 100 : 50 },
			...(i ? [] : [{ key: "d", day: "", shop: "軽微", yen: 51 }]),
		],
	}));
	const read = () => spendingView(data, month, "2025-07");
	expect(read().suggestion).toMatchObject({ shop: "月額", reason: "毎月同額だった支出の増加" });
	expect(read().shops.find((s) => s.shop === "軽微")?.candidate).toBe(false);
	const row = data[1]?.entries[0];
	if (!row) throw Error();
	row.necessary = true;
	expect(read().suggestion?.shop).toBe("外食");
	expect(read().total).toBe(21901);
});

it("estimates usage categories locally including refunds and only compares complete periods", () => {
	const rows = [0, 1, 2, 3].map((i) => ({
		month: shiftMonth("2026-10", -i),
		version: 1,
		complete: true,
		source: "test",
		entries: [
			{ key: "1", day: "01", shop: "カフェＡ", yen: i ? 500 : 1000 },
			{ key: "2", day: "02", shop: "カフェＡ", yen: -100 },
			{ key: "3", day: "03", shop: "レストランB", yen: 200 },
			{ key: "4", day: "04", shop: "EC", yen: 100 },
		],
	}));
	const view = () => spendingView(rows, "2026-10", "2026-11");
	expect(view().purposes).toEqual([
		{ name: "外食", yen: 1100, average: 600 },
		{ name: "用途不明", yen: 100, average: 100 },
	]);
	expect(view().total).toBe(1200);
	const first = rows[0];
	if (!first) throw Error();
	first.complete = false;
	expect(view().purposes[0]?.average).toBeNull();
});

import { spendingInsight } from "../../src/application/balances/consult";
import { reviewMonth, targetMonth } from "../../src/application/balances/review-month";
it("keeps refunded shops separate and never targets necessary expenses", () => {
	const month = "2025-01";
	const cards = spendingView(
		[
			{
				month,
				source: "架空",
				complete: false,
				version: 1,
				totals: [
					{ shop: "必需", count: 1, yen: 10000, necessary: 1, refund: 0 },
					{ shop: "返品", count: 2, yen: -300, refund: 1 },
					{ shop: "例", count: 1, yen: 500, refund: 0 },
				],
			},
		],
		month,
		"2025-02",
	);
	const result = spendingInsight(cards, true);
	expect(result).toContain("1回のみ 10,500円");
	expect(result).toContain("差引-300円");
	expect(result).toContain("「例」");
	expect(result).not.toMatch(/必需|固定費|浪費|業種/);
});
it("anchors an implicit month at the original request even across midnight JST", () => {
	const ctx = {
		at: Date.parse("2030-01-01T00:01:00+09:00"),
		previous: { text: "支出は？", occurredAt: Date.parse("2029-12-31T23:59:00+09:00") },
		detail: true,
	};
	expect(targetMonth(ctx.previous.text, { at: ctx.previous.occurredAt, previous: undefined })).toBe(
		"2029-11",
	);
	expect(targetMonth("10月と11月", ctx)).toBeNull();
	expect(reviewMonth("もっと分析して", ctx)).toBe("2029-11");
	expect(reviewMonth("先月は？", ctx)).toBe("2029-12");
	expect(reviewMonth("もっと分析して", { ...ctx, previous: undefined })).toBeNull();
});
