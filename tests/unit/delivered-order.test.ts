import { expect, it, vi } from "vitest";
import { checkedRead } from "../../src/application/balances/review-month";
import { displayedOrder, positions } from "../../src/domain/threads/delivered-order";
it("uses the sent order and never substitutes a new item with the same label", () => {
	const rows = ["野鳥館", "竹林園", "科学室"].map((label, i) => ({
		label,
		id: String(i),
		version: 1,
	}));
	const order = displayedOrder("竹林園、野鳥館、科学室", rows);
	expect(order.map((x) => x.id)).toEqual(["1", "0", "2"]);
	expect(
		positions(order, [
			{ id: "x", label: "水族館", version: 2 },
			rows[1] as (typeof rows)[number],
			rows[0] as (typeof rows)[number],
			rows[2] as (typeof rows)[number],
		])[1],
	).toMatchObject({ previous: 2, now: 3 });
	expect(positions(order, [{ id: "new", label: "野鳥館", version: 2 }])[1]).toEqual({
		previous: 2,
		absent: true,
	});
	expect(displayedOrder("竹林園、竹林園", rows)).toEqual([]);
	expect(displayedOrder("竹林園", rows.concat(rows))).toEqual([]);
});
it("rejects a mismatched empty result and only retries the read once", async () => {
	const read = vi
		.fn()
		.mockResolvedValue({ month: 5, count: 0 })
		.mockResolvedValueOnce({ month: 5, count: 0 })
		.mockResolvedValueOnce({ month: 4, count: 2 });
	const check = vi.fn();
	const matches = (r: { month: number }) => r.month === 4;
	expect(await checkedRead(read, matches, check)).toEqual({ month: 4, count: 2 });
	expect(check.mock.calls).toEqual([["mismatch"], ["verified"]]);
	await expect(checkedRead(read, matches)).rejects.toThrow("Unverified");
	expect(read).toHaveBeenCalledTimes(4);
});
it("uses ranks within a collection and rejects prose, missing labels and a mixed list", () => {
	const rows = ["米", "麦", "花", "空"].map((label, i) => ({
		id: String(i),
		label,
		collection: i < 2 ? "food" : "holiday",
		rank: (i % 2) + 1,
		version: 2,
	}));
	const sent = displayedOrder("休日\n1. 花\n2. 空", rows);
	expect(positions(sent, rows)[1]).toMatchObject({ previous: 2, now: 2, collection: "holiday" });
	for (const bad of ["1. 水\n2. 空", "空に行きました", "1. 花\n3. 空", "1. 麦\n2. 花"])
		expect(displayedOrder(bad, rows)).toEqual([]);
});
