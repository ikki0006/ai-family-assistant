import { expect, test } from "@playwright/test";
test("family sees totals, editor keeps locked pension allocations and submits a reviewed update", async ({
	page,
}) => {
	const profile = {
		category: "投資信託",
		plan: "企業型DC",
		liquid: "引き出し制限あり",
		bank: "架空",
		holder: "家族",
		included: true,
	};
	const summary = {
		count: 1,
		invalid: [],
		delta: null,
		trend: [{ month: "2026-01", net: "10000", complete: true, confirmed: 1 }],
		total: "10000",
		liability: "0",
		ready: "0",
		liquid: [{ name: profile.liquid, yen: "10000" }],
	};
	const account = {
		id: "a",
		name: "年金",
		profile,
		version: 1,
		head: 1,
		history: [{ seq: 1, at: "2026-01-01T00:00:00.000Z", yen: 10000, details: null }],
	};
	let sent: unknown;
	await page.route("**/api/assets", (r) => {
		if (r.request().method() === "POST") {
			sent = r.request().postDataJSON();
			return r.fulfill({ json: { ok: true } });
		}
		return r.fulfill({
			json: {
				viewer: "a",
				accounts: [account],
				summary,
				categories: ["未分類", "預貯金", "投資信託"],
				plans: ["未確認", "通常", "企業型DC"],
				liquidity: ["未確認", "すぐ使える", "引き出し制限あり"],
			},
		});
	});
	await page.goto("/app/?view=assets");
	await expect(page.getByText("家族の純資産")).toBeVisible();
	await page.getByRole("button", { name: "登録・まとめて更新" }).click();
	await page.getByText("残高を更新", { exact: true }).click();
	await page.getByLabel("残高・評価額").fill("１２，０００");
	await page.getByRole("button", { name: "＋ 内訳を追加" }).click();
	const row = page.getByRole("group", { name: "内訳", exact: true });
	await row.getByLabel("種類").selectOption("預貯金");
	await expect(row.getByLabel("流動性")).toHaveValue("引き出し制限あり");
	await row.getByLabel("金額（円）").fill("9000");
	await page.getByText("確認一覧に追加").click();
	await expect(page.getByText(/前回差/)).toBeVisible();
	expect(sent).toBeUndefined();
	await page.getByRole("button", { name: /まとめて保存/ }).click();
	await expect(page.getByText("保存しました。")).toBeVisible();
	expect(sent).toMatchObject({
		type: "record",
		yen: 12000,
		details: {
			parts: [
				{ yen: 9000, plan: "企業型DC" },
				{ yen: 3000, liquid: "引き出し制限あり" },
			],
		},
	});
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("keeps pre-family records outside the family view until sharing is confirmed", async ({
	page,
}) => {
	let writes = 0;
	await page.route("**/api/assets", (r) => {
		if (r.request().method() === "POST") writes++;
		return r.fulfill({
			json: {
				viewer: "a",
				accounts: [],
				summary: { count: 0, invalid: [], trend: [], delta: null },
				categories: ["未分類"],
				plans: ["未確認"],
				liquidity: ["未確認"],
			},
		});
	});
	await page.goto("/app/?view=assets");
	await expect(page.getByText("家族の純資産")).toBeVisible();
	await expect(page.getByText(/以前MCPで登録した口座/)).toHaveCount(0);
	await page.getByRole("button", { name: "登録・まとめて更新" }).click();
	await expect(page.getByText("口座はまだありません。")).toBeVisible();
	await expect(page.getByText("以前の記録を引き継ぐ")).toHaveCount(0);
	await expect(page.getByRole("button", { name: "履歴を含めて家族に共有する" })).toHaveCount(0);
	await expect(page.getByText("＋ 口座・資産を追加")).toBeVisible();
	expect(writes).toBe(0);
});
