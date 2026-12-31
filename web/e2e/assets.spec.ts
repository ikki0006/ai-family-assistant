import { type Page, expect, test } from "@playwright/test";
async function tab(page: Page, name: string) {
	await page
		.getByRole("navigation", { name: "資産", exact: true })
		.getByRole("link", { name, exact: true })
		.click();
}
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
		weekly: {
			count: 1,
			excluded: 0,
			current: {
				day: "2026-01-04",
				observed: "2026-01-03T23:00:00Z",
				missing: 0,
				count: 1,
				unknown: 0,
				unverified: 1,
				net: "10000",
				ready: "0",
			},
			previous: { day: "2025-12-28", missing: 1 },
			delta: null,
		},
		count: 1,
		invalid: [],
		delta: null,
		trend: [
			{ month: "2026-01", net: "10000", complete: true, confirmed: 1, balances: [], category: [] },
		],
		total: "10000",
		liability: "0",
		ready: "0",
		annual: [],
		category: [{ name: profile.category, yen: "10000" }],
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
				settings: { version: 0, weekly: false, report: false, goal: null },
				progress: null,
				accounts: [account],
				summary,
				categories: ["未分類", "預貯金", "投資信託"],
				plans: ["未確認", "通常", "企業型DC"],
				liquidity: ["未確認", "すぐ使える", "引き出し制限あり"],
			},
		});
	});
	await page.route("**/api/reminders", (route) => route.fulfill({ json: { reminders: [] } }));
	await page.goto("/app/");
	const menu = page.getByRole("navigation", { name: "家族のメニュー" });
	await expect(menu.getByRole("link")).toHaveText(["予定", "暮らし", "資産", "くろひつじ"]);
	const assets = menu.getByRole("link", { name: "資産" });
	await assets.click();
	await expect(page).toHaveURL(/\/app\/\?view=assets$/);
	await expect(assets).toHaveAttribute("aria-current", /page|true/);
	await expect(page.getByRole("navigation")).toHaveCount(2);
	await expect(
		page.getByRole("navigation", { name: "資産", exact: true }).getByRole("link"),
	).toHaveText(["概要", "家計", "将来", "口座"]);
	await expect(page.getByText("家族の純資産")).toBeVisible();
	await tab(page, "口座");
	const history = page.getByText("履歴（直近100件まで）");
	await history.click();
	await expect(page.locator("details time")).toHaveCount(1);
	await history.click();
	await expect(page.locator("details time")).toHaveCount(0);
	await expect(page.getByText("Moneytree連携分の週次比較")).toBeVisible();
	await expect(page.getByText(/最終取得 08:00/)).toBeVisible();
	await expect(page.getByText("比較待ち")).toBeVisible();

	await page.getByText("残高を更新", { exact: true }).click();
	await page.getByLabel("残高・評価額").fill("１２，０００");
	await page.getByRole("button", { name: "＋ 内訳を追加" }).click();
	const row = page.getByRole("group", { name: "内訳", exact: true });
	await row.getByLabel("種類").selectOption("預貯金");
	await expect(row.getByLabel("流動性")).toHaveValue("引き出し制限あり");
	await row.getByLabel("金額（円）").fill("9000");
	await page.getByText("確認一覧に追加").click();
	await expect(page.getByText(/前回差/)).toBeVisible();
	await expect(page.getByRole("button", { name: /まとめて保存/ })).toBeInViewport();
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
				settings: { version: 0, weekly: false, report: false, goal: null },
				progress: null,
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
	await expect(page.getByText("Moneytree連携分の週次比較")).toHaveCount(0);
	await expect(page.getByText(/以前MCPで登録した口座/)).toHaveCount(0);
	await tab(page, "口座");
	await expect(page.getByText("口座はまだありません。")).toBeVisible();
	await expect(page.getByText("以前の記録を引き継ぐ")).toHaveCount(0);
	await expect(page.getByRole("button", { name: "履歴を含めて家族に共有する" })).toHaveCount(0);
	await expect(page.getByText("＋ 口座・資産を追加")).toBeVisible();
	expect(writes).toBe(0);
});

test("shares a family goal and explicitly enables or disables priced LINE reports", async ({
	page,
}) => {
	let settings: {
		version: number;
		goal: { month: string; yen: number } | null;
		weekly: boolean;
		report: boolean;
	} = { version: 0, goal: null, weekly: false, report: false };
	await page.route("**/api/assets", (r) => {
		if (r.request().method() === "POST") {
			const body = r.request().postDataJSON();
			expect(body.type).toBe("settings");
			expect(body.version).toBe(settings.version);
			settings = {
				version: settings.version + 1,
				weekly: body.weekly,
				report: body.report,
				goal: body.goal,
			};
			return r.fulfill({ json: { ok: true } });
		}
		return r.fulfill({
			json: {
				viewer: "family",
				settings,
				progress: settings.goal ? { percent: "40", remaining: "60000" } : null,
				summary: {
					count: 1,
					invalid: [],
					trend: [
						{
							month: "2026-03",
							net: "40000",
							complete: true,
							confirmed: 1,
							balances: [],
							category: [],
						},
					],
					total: "40000",
					liability: "0",
					ready: "40000",
					delta: null,
					category: [],
					annual: [],
					liquid: [],
				},
				accounts: [],
				categories: [],
				liquidity: [],
				plans: [],
			},
		});
	});
	await page.goto("/app/?view=assets");
	let link = false;
	await page.route("**/api/briefings", (r) => {
		if (r.request().method() === "POST") {
			const v = r.request().postDataJSON();
			expect(v.morningAt).toBe("08:00");
			link = v.assetReminder;
			return r.fulfill({ json: { ok: true } });
		}
		return r.fulfill({
			json: { settings: { assetReminder: link, version: 1, morning: true, morningAt: "08:00" } },
		});
	});
	await tab(page, "将来");
	const edit = page.getByText("目標とLINE配信を設定");
	await edit.click();
	await page.getByText("月初の案内を開始").click();
	await expect(page.getByText("月初の案内を停止")).toBeVisible();
	expect(link).toBe(true);
	const report = page.getByRole("checkbox", { name: /家族LINE/ });
	await expect(report).not.toBeChecked();
	await page.getByLabel("目標額（円）").fill("１００，０００");
	await page.getByLabel("目標月").fill("2030-12");
	const weekly = page.getByRole("checkbox", { name: /月曜の朝/ });
	await expect(weekly).toBeDisabled();
	await report.check();
	await expect(weekly).not.toBeChecked();
	await weekly.check();
	const save = page.getByRole("button", { name: "設定を保存" });
	await save.click();
	await expect(page.getByText("あと 60,000円")).toBeVisible();
	expect(settings).toEqual({
		version: 1,
		weekly: true,
		report: true,
		goal: { month: "2030-12", yen: 100000 },
	});
	await edit.click();
	await expect(weekly).toBeChecked();
	await report.uncheck();
	await expect(weekly).not.toBeChecked();
	await page.getByLabel("目標額（円）").fill("");
	await page.getByLabel("目標月").fill("");
	await save.click();
	await expect(page.getByText("LINE金額配信 オフ")).toBeVisible();
	expect(settings).toEqual({ version: 2, weekly: false, report: false, goal: null });
});

test("explores family totals, allocations, separate debt and target projections across months and years", async ({
	page,
}, info) => {
	const categories = ["未分類", "預貯金", "現金", "投資信託", "株式"];
	const accounts = ["生活口座", "運用口座", "住宅ローン"].map((name, i) => ({
		id: String(i),
		name,
		profile: {
			included: true,
			bank: "",
			holder: "",
			category: i === 2 ? "借入" : "預貯金",
			liquid: "未確認",
			plan: "通常",
		},
		head: 1,
		version: 1,
		history: [
			{
				seq: 1,
				at: "2026-06-01T00:00:00.000Z",
				yen: [3400000, 4800000, -1000000][i],
				details: null,
			},
		],
	}));
	const period = (i: number) => {
		const month = new Date(Date.UTC(2026, 5 - i, 1)).toISOString().slice(0, 7);
		const cash = 3400000 - i * 30000;
		const fund = 4800000 - i * 60000;
		return {
			month,
			net: String(cash + fund - 1000000),
			complete: i !== 8,
			confirmed: i === 8 ? 2 : 3,
			balances: [cash, fund, -1000000].map((v, j) => ({
				id: String(j),
				yen: String(v),
				confirmed: i !== 8 || j !== 0,
			})),
			category: [
				{ name: "預貯金", yen: String(cash) },
				{ name: "投資信託", yen: String(fund) },
			],
		};
	};
	const summary = {
		count: 3,
		invalid: [],
		total: "8200000",
		liability: "1000000",
		ready: "3400000",
		delta: "90000",
		trend: Array.from({ length: 12 }, (_, i) => period(i)),
		annual: [0, 6, 18, 30, 42].map(period),
		category: period(0).category,
		plan: [],
		holder: [{ name: "家族", yen: "7200000" }],
		liquid: [
			{ name: "すぐ使える", yen: "3400000" },
			{ name: "売却・出金が必要", yen: "4800000" },
		],
	};
	const data = {
		viewer: "example",
		funds: {
			month: "2026-06",
			version: 1,
			monthly: "7100",
			deposits: [{ id: "0", reserved: 29000, free: 3371000 }],
			goals: [
				{
					id: "g",
					month: "2027-04",
					name: "教育費",
					yen: 100000,
					shares: [],
					status: { held: 29000, planned: 29000, missing: 71000, monthly: 7100 },
				},
			],
		},
		household: [
			{
				month: "2026-05",
				income: 400000,
				consumption: 340000,
				version: 1,
				result: { savings: 60000, rate: "15.0" },
				difference: "52900",
				netChange: "90000",
			},
		],
		accounts,
		categories,
		plans: ["通常"],
		liquidity: ["未確認"],
		summary,
		settings: {
			goal: { month: "2027-06", yen: 8000000 },
			version: 1,
			weekly: false,
			report: false,
		},
		progress: { percent: "90", remaining: "800000" },
	};
	await page.route("**/api/assets", (r) => r.fulfill({ json: data }));
	await page.goto("/app/?view=assets");
	await expect(page.getByText(/確保済み 29,000円 ・ 未配分 3,371,000円/)).toBeVisible();
	await expect(page.getByText("29%", { exact: true })).toBeVisible();
	await expect(page.getByText("15.0%", { exact: true })).toBeVisible();
	expect(await page.evaluate(() => document.body.scrollHeight <= innerHeight * 2)).toBe(true);
	await page.screenshot({ path: info.outputPath("overview.png"), fullPage: true });
	await tab(page, "将来");
	await expect(page.getByText("2027年3月に目標額に届くペースです。")).toBeVisible();
	await expect(page.getByText("今月の達成率（速報）")).toBeVisible();
	await expect(page.getByText("月 68,462円", { exact: true })).toBeVisible();
	await tab(page, "口座");
	await expect(page.getByText("58.5%")).toBeVisible();
	await expect(page.getByText("41.5%")).toBeVisible();
	await expect(page.locator("svg circle[stroke]").first()).not.toHaveCSS("stroke", "none");
	const button = (name: string) => page.getByRole("button", { name, exact: true });
	await button("種類別").click();
	await expect(button("2026年6月 8,200,000円").locator("rect")).toHaveCount(2);
	await expect(page.getByText("2026年6月 総資産")).toBeVisible();
	await page.screenshot({ path: info.outputPath("assets.png"), fullPage: true });
	await page.evaluate(() => document.documentElement.classList.add("dark"));
	await button("年別").click();
	await button("2025年12月 7,660,000円").click();
	await expect(page.getByText("2025年12月 総資産")).toBeVisible();
	await button("口座別").click();
	await page.getByLabel("推移を確認する口座").selectOption("2");
	await expect(button("2025年12月 -1,000,000円")).toHaveAttribute("aria-pressed", "true");
	await button("月別").click();
	await expect(button("2026年6月 -1,000,000円")).toHaveAttribute("aria-pressed", "true");
	await button("名義").click();
	await expect(page.getByRole("heading", { name: "名義別の純資産" })).toBeVisible();
	await button("純資産").click();
	await button("2025年10月 暫定 6,480,000円").click();
	await expect(page.getByText("暫定 6,480,000円").first()).toBeVisible();
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

// Retirement regression for the former manual checks.
test("bank checks are manual and simulated operation is on a separate tab", async ({ page }) => {
	const calls: unknown[] = [];
	await page.route("**/api/assets", (route) =>
		route.fulfill({
			json: {
				viewer: "a",
				accounts: [],
				settings: { version: 0, weekly: false, report: false, goal: null },
				progress: null,
				summary: {
					invalid: [],
					count: 0,
					trend: [],
					annual: [],
					category: [],
					liquid: [],
					delta: null,
				},
				categories: ["未分類"],
				plans: ["未確認"],
				liquidity: ["未確認"],
			},
		}),
	);
	await page.route("**/api/assets/check", (route) => {
		calls.push(route.request().url());
		return route.abort();
	});
	await page.goto("/app/?view=assets");
	await expect(page.getByText("家族の純資産")).toBeVisible();
	await expect(page.getByText("銀行の接続テスト")).toHaveCount(0);
	await tab(page, "口座");
	await expect(page.getByText("口座はまだありません。")).toBeVisible();
	await expect(page.getByText(/口座・資産を追加/)).toBeVisible();
	await expect(page.getByText("銀行の接続テスト")).toHaveCount(0);
	await expect(page.getByRole("button", { name: "2行を確認" })).toHaveCount(0);
	await expect(page.getByText(/操作デモ/)).toHaveCount(0);
	await expect(page.locator('a[href*="browser.run"]')).toHaveCount(0);
	expect(page.context().pages()).toHaveLength(1);
	expect(calls).toEqual([]);
});

test("sets aside funds without posting a balance", async ({ page }) => {
	let sent: unknown;
	let version = 0;
	await page.route("**/api/assets", (r) => {
		if (r.request().method() === "POST") {
			sent = r.request().postDataJSON();
			return r.fulfill({ json: { ok: true } });
		}
		return r.fulfill({
			json: {
				viewer: "me",
				categories: ["未分類"],
				plans: ["未確認"],
				liquidity: ["未確認"],
				settings: { version: 0, goal: null },
				progress: null,
				accounts: [],
				summary: { invalid: [], trend: [], count: 0, pending: [], delta: null },
				funds: { month: "2026-01", version, deposits: [], goals: [] },
			},
		});
	});
	await page.goto("/app/?view=assets");
	await tab(page, "将来");
	await page.getByRole("button", { name: "目的を追加" }).click();
	await page.getByLabel("目的", { exact: true }).fill("外壁修繕");
	await page.getByLabel("目標額（円）", { exact: true }).first().fill("2000000");
	await page.getByLabel("積み立て完了月").fill("2030-02");
	version++;
	await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
	await expect(page.getByText(/編集中に積み立て/)).toBeVisible();
	await expect(page.getByLabel("目的", { exact: true })).toHaveValue("外壁修繕");
	await page.getByText("今月分を確定").click();
	await expect
		.poll(() => sent)
		.toMatchObject({
			type: "fund",
			version: 0,
			goal: { name: "外壁修繕", yen: 2000000, month: "2030-02", shares: [] },
		});
});

test("previews monthly CSV locally before sharing selected rows", async ({ page }) => {
	let sent: unknown;
	await page.route("**/api/assets", (r) =>
		r.fulfill({
			json: {
				viewer: "me",
				categories: [],
				plans: [],
				liquidity: [],
				settings: { version: 0, goal: null },
				accounts: [],
				summary: { invalid: [], count: 0, trend: [], delta: null },
				funds: { month: "2026-01", version: 0, deposits: [], goals: [] },
			},
		}),
	);
	await page.route("**/api/spending", (r) => {
		if (r.request().method() === "POST") {
			sent = r.request().postDataJSON();
			return r.fulfill({ json: { ok: true } });
		}
		return r.fulfill({
			json: {
				current: {
					month: r.request().headers()["x-family-month"],
					entries: [],
					version: 0,
					source: "",
					complete: false,
				},
			},
		});
	});
	await page.goto("/app/?view=assets");
	await tab(page, "家計");
	await page.getByRole("button", { name: /カード利用分析/ }).click();
	await page.getByLabel("利用明細CSV").setInputFiles({
		name: "detail.csv",
		mimeType: "text/csv",
		buffer: Buffer.from(
			"利用日/キャンセル日,利用店名・商品名,利用者,決済方法,支払区分,利用金額,手数料,支払総額,当月支払金額,翌月以降繰越金額,調整額,当月お支払日\n2025/12/10,架空店,本人,カード,1回,350,0,350,350,0,0,2026/1/27",
		),
	});
	await expect(page.getByLabel(/カードの呼び名/)).toHaveValue("PayPayカード");
	await expect(page.getByText(/保存対象 1件/)).toBeVisible();
	expect(sent).toBeUndefined();
	await page.reload();
	await tab(page, "家計");
	await page.getByRole("button", { name: /カード利用分析/ }).click();
	await page.getByLabel(/カードの呼び名/).fill("架空");
	await page.getByLabel("利用明細CSV").setInputFiles({
		name: "test.csv",
		mimeType: "text/csv",
		buffer: Buffer.from(
			"利用日,利用店名,利用金額\n2025/12/10,架空店,350\n2025/12/10,架空店,350\n2026/1/1,対象外,200",
		),
	});
	await expect(page.getByText(/保存対象 1件/)).toBeVisible();
	expect(sent).toBeUndefined();
	await tab(page, "口座");
	await tab(page, "家計");
	await expect(page.getByText(/保存対象 1件/)).toBeVisible();
	await page.getByText(/月末までの利用/).click();
	page.once("dialog", (d) => d.accept());
	await page.getByRole("button", { name: "選択した明細を保存" }).click();
	await expect
		.poll(() => sent)
		.toMatchObject({
			month: "2025-12",
			source: "架空",
			complete: true,
			entries: [{ day: "2025-12-10", shop: "架空店", yen: 350 }],
		});
});
test("saves family totals independently of card spending", async ({ page }) => {
	let sent: unknown;
	await page.route("**/api/assets", (r) => {
		if (r.request().method() === "POST") {
			sent = r.request().postDataJSON();
			return r.fulfill({ json: { ok: true } });
		}
		const row = sent
			? {
					income: 400000,
					consumption: 340000,
					version: 1,
					result: { savings: 60000, rate: "15.0" },
					difference: null,
				}
			: { income: null, consumption: null, version: 0, result: null, difference: null };
		return r.fulfill({
			json: {
				viewer: "a",
				categories: [],
				plans: [],
				liquidity: [],
				settings: { version: 0, goal: null },
				accounts: [],
				summary: { invalid: [], count: 0, trend: [], delta: null },
				funds: { month: "2026-01", version: 0, deposits: [], goals: [], monthly: "0" },
				household: [{ ...row, month: "2025-12" }],
			},
		});
	});
	await page.goto("/app/?view=assets");
	await tab(page, "家計");
	await page.getByText("家族の手取りと消費支出を確認・入力").click();
	await page.getByLabel("手取り収入（円）").fill("400,000");
	await page.getByLabel("消費支出（円）").fill("340000");
	await page.getByText("家計収支を保存").click();
	await expect(page.getByText(/貯蓄率.*15.0%/)).toBeVisible();
	expect(sent).toEqual({
		type: "household",
		month: "2025-12",
		version: 0,
		income: 400000,
		consumption: 340000,
		principal: null,
	});
});

test("previews overlapping goals without writing balances or assumptions", async ({ page }) => {
	let writes = 0;
	const goals = ["入学", "修繕"].map((name, i) => ({
		name,
		id: String(i),
		month: "2026-04",
		yen: 100000,
		shares: [],
		status: { planned: 0, held: 0, monthly: 25000, missing: 100000 },
	}));
	await page.route("**/api/assets", (r) => {
		if (r.request().method() === "POST") writes++;
		return r.fulfill({
			json: {
				viewer: "a",
				settings: { version: 0, goal: null },
				categories: [],
				plans: [],
				liquidity: [],
				accounts: [],
				summary: { invalid: [], count: 0, trend: [], delta: null },
				household: [
					{
						month: "2025-11",
						version: 1,
						income: 320000,
						consumption: 290000,
						principal: 8000,
						result: { savings: 30000, rate: "9.4" },
						difference: "-20000",
						netChange: null,
					},
				],
				funds: { month: "2025-12", version: 1, goals, deposits: [], monthly: "50000" },
			},
		});
	});
	await page.goto("/app/?view=assets");
	await tab(page, "将来");
	await page.getByText("ライフプラン・将来の試算").click();
	await expect(page.getByText(/合計 200,000円/)).toBeVisible();
	await expect(page.getByLabel("月の手取り（円）")).toHaveValue("320000");
	await expect(page.getByLabel("月の生活費（円）")).toHaveValue("290000");
	const principal = page.getByLabel(/月の元本返済/);
	await expect(principal).toHaveValue("8000");
	await principal.fill("0");
	await page.getByLabel("月の手取り（円）").fill("340000");
	await page.getByText("先月の実績に戻す").click();
	await expect(page.getByLabel("月の手取り（円）")).toHaveValue("320000");
	await expect(principal).toHaveValue("8000");
	await principal.fill("0");
	await page.getByLabel("月の手取り（円）").fill("340000");
	await page.getByLabel("月の生活費（円）").fill("300000");
	await page.getByText("期限まで試算").click();
	await expect(page.getByText(/2026年4月に初めて不足/)).toBeVisible();
	await page.getByLabel("月の手取り（円）").fill("350000");
	await page.getByText("期限まで試算").click();
	await expect(page.getByText(/最後の期限まで不足はありません/)).toBeVisible();
	expect(writes).toBe(0);
});

test("shows the monthly suggestion once and removes it when resolved", async ({ page }) => {
	let resolved = false;
	await page.route("**/api/assets", (r) =>
		r.fulfill({
			json: {
				viewer: "a",
				settings: { version: 0, goal: null },
				categories: [],
				plans: [],
				liquidity: [],
				accounts: [],
				summary: { invalid: [], count: 0, trend: [], delta: null },
				funds: { month: "2025-12", version: 1, goals: [], deposits: [], monthly: "0" },
				review: resolved
					? null
					: {
							topic: "fund",
							title: "修繕の積み立て",
							reason: "計画に対して1万円遅れています。",
							action: "期限を見直しませんか？",
						},
			},
		}),
	);
	await page.goto("/app/?view=assets");
	const heading = page.getByRole("heading", { name: "くろひつじから今月の提案" });
	await expect(heading).toBeVisible();
	await expect(page.getByText("期限を見直しませんか？")).toBeVisible();
	await page.getByRole("link", { name: /くろひつじから今月の提案/ }).click();
	await expect(page).toHaveURL(/view=future/);
	await page.goBack();
	await expect(heading).toBeVisible();
	resolved = true;
	await page.getByRole("button", { name: "更新", exact: true }).click();
	await expect(heading).toHaveCount(0);
});

test("reuses only checked balances and shows reserved deposits separately", async ({ page }) => {
	const accounts = [
		{
			id: "a",
			version: 2,
			head: 8,
			name: "生活口座",
			history: [{ at: "2026-02-02T00:00:00Z", seq: 8, yen: 500000 }],
			profile: {
				included: true,
				category: "預貯金",
				bank: "架空銀行",
				liquid: "すぐ使える",
				plan: "通常",
				holder: "家族",
			},
		},
	];
	const goals = ["入学", "修繕"].map((name, i) => ({
		id: String(i),
		name,
		month: "2027-02",
		yen: 200000,
		shares: [{ id: "a", yen: 50000 }],
		confirmed: "2026-01",
		status: null,
	}));
	let free: number | null = null;
	let sent: unknown;
	await page.route("**/api/assets", (r) => {
		if (r.request().method() === "POST") {
			sent = r.request().postDataJSON();
			return r.fulfill({ status: 409, json: { error: "conflict" } });
		}
		return r.fulfill({
			json: {
				viewer: "me",
				accounts,
				settings: { version: 0, goal: null },
				categories: ["預貯金"],
				plans: ["通常"],
				liquidity: ["すぐ使える"],
				summary: {
					invalid: [],
					count: 1,
					trend: [],
					delta: null,
					category: [],
					liquid: [],
					annual: [],
				},
				funds: {
					version: 3,
					goals,
					month: "2026-02",
					deposits: [{ id: "a", free, reserved: 100000 }],
					monthly: null,
				},
			},
		});
	});
	await page.goto("/app/?view=future");
	await expect(page.getByText("目的を追加")).toBeVisible();
	const confirm = page.getByText("変更のない配分をまとめて確認");
	await expect(confirm).toHaveCount(0);
	free = 400000;
	await page.getByRole("button", { name: "更新", exact: true }).click();
	await confirm.click();
	expect(sent).toBeUndefined();
	await page.getByText("配分を変えずに今月分を確定").click();
	await expect(page.getByRole("alert")).toBeVisible();
	expect(sent).toEqual({
		type: "fund",
		asOf: "2026-02",
		version: 3,
		close: false,
		targets: [{ id: "a", version: 2, head: 8 }],
		goal: { id: "0", name: "入学", month: "2027-02", yen: 200000, shares: goals[0]?.shares },
		others: [{ id: "1", shares: goals[1]?.shares }],
	});
});

test("reviews excluded payments before saving an edited Moneytree proposal", async ({ page }) => {
	let sent: unknown;
	await page.route("**/api/assets", (r) => {
		if (r.request().method() === "POST") {
			sent = r.request().postDataJSON();
			return r.fulfill({ json: { ok: true } });
		}
		const draft = {
			accounts: 2,
			count: 5,
			income: 400000,
			salary: 400000,
			living: 50000,
			interest: 5000,
			principal: 10000,
			consumption: 75000,
			excluded: 0,
			cardPayments: 20000,
			summary: 55000,
			summaryGap: -20000,
			unresolved: 1,
			unknownIn: 0,
			unknownOut: 4500,
			needsReview: true,
		};
		return r.fulfill({
			json: {
				viewer: "a",
				categories: [],
				plans: [],
				liquidity: [],
				settings: { version: 0, goal: null },
				accounts: [],
				summary: { invalid: [], count: 0, trend: [], delta: null },
				funds: { month: "2026-01", version: 0, deposits: [], goals: [], monthly: "0" },
				household: [
					{
						month: "2025-12",
						income: null,
						consumption: null,
						principal: null,
						result: null,
						version: 2,
						draft,
					},
					{
						month: "2025-11",
						income: 400000,
						consumption: 75000,
						principal: 10000,
						result: { savings: 325000, rate: "81.3" },
						available: "315000",
						difference: null,
						version: 1,
						direct: [{ name: "住居", yen: 50000 }],
						draft: { ...draft, needsReview: false, unresolved: 0, unknownOut: 0 },
					},
				],
			},
		});
	});
	await page.goto("/app/?view=assets");
	await tab(page, "家計");
	const month = page.getByLabel("家計収支の月");
	await month.selectOption("2025-11");
	await expect(page.getByText("Moneytree・自動集計")).toBeVisible();
	await expect(page.getByText(/家計収支.*325,000円/)).toBeVisible();
	await expect(page.getByText("住居", { exact: true })).toBeVisible();
	await expect(page.getByLabel("消費支出（円）")).toBeHidden();
	await page.getByText("手動で補正", { exact: true }).click();
	await expect(page.getByLabel("消費支出（円）")).toHaveValue("75000");
	await month.selectOption("2025-12");
	await expect(page.getByText(/未分類1件/)).toBeVisible();
	await expect(page.getByLabel("消費支出（円）")).toHaveValue("75000");
	await page.getByLabel("消費支出（円）").fill("79500");
	const save = page.getByRole("button", { name: "家計案を確定" });
	await save.click();
	expect(sent).toBeUndefined();
	await page.getByLabel(/未反映の取引/).check();
	page.once("dialog", (d) => d.accept());
	await save.click();
	await expect
		.poll(() => sent)
		.toEqual({
			type: "household",
			month: "2025-12",
			version: 2,
			fromBank: true,
			income: 400000,
			consumption: 79500,
			principal: 10000,
		});
});

test("filters unknown merchants without changing the monthly total", async ({ page }) => {
	await page.route("**/api/assets", (r) =>
		r.fulfill({
			json: {
				viewer: "me",
				categories: [],
				plans: [],
				liquidity: [],
				settings: { version: 0, goal: null },
				accounts: [],
				summary: { invalid: [], count: 0, trend: [], delta: null },
				funds: { month: "2026-01", version: 0, deposits: [], goals: [] },
			},
		}),
	);
	await page.route("**/api/spending", (r) =>
		r.fulfill({
			json: {
				current: {
					month: r.request().headers()["x-family-month"],
					entries: [],
					version: 1,
					source: "架空カード",
					complete: true,
				},
				total: 890,
				previous: null,
				average: null,
				shops: [
					{ shop: "架空商店", purpose: "用途不明", count: 1, yen: 500, previous: null },
					{
						shop: "架空市場",
						familyPurpose: "食料品",
						purpose: "食料品",
						count: 1,
						yen: 390,
						previous: null,
					},
				],
			},
		}),
	);
	await page.goto("/app/?view=assets");
	await tab(page, "家計");
	await page.getByRole("button", { name: /カード利用分析/ }).click();
	await page.getByText("利用先ごとの内訳").click();
	await expect(page.getByText("食料品（家族設定）")).toBeVisible();
	await page.getByLabel(/用途不明だけ表示/).check();
	await expect(page.getByText("架空市場", { exact: true })).toHaveCount(0);
	await expect(page.getByText("架空商店", { exact: true })).toBeVisible();
	await expect(page.getByText(/890円/).first()).toBeVisible();
});

test("shows combined card totals without a bulk editor and saves one selected card", async ({
	page,
}) => {
	await page.route("**/api/assets", (r) =>
		r.fulfill({
			json: {
				viewer: "me",
				categories: [],
				plans: [],
				liquidity: [],
				settings: { version: 0, goal: null },
				accounts: [],
				summary: { invalid: [], count: 0, trend: [], delta: null },
				funds: { month: "2026-01", version: 0, deposits: [], goals: [] },
			},
		}),
	);
	const white = "b".repeat(32);
	const cards = [
		{ cardId: "a".repeat(32), source: "青カード", complete: true },
		{ cardId: white, source: "白カード", complete: false },
	];
	let saved: unknown;
	await page.route("**/api/spending", (r) => {
		if (r.request().method() === "POST") {
			saved = r.request().postDataJSON();
			return r.fulfill({ json: { ok: true } });
		}
		const selected = r.request().headers()["x-family-card"];
		const single = selected === white;
		return r.fulfill({
			json: {
				current: {
					month: "2025-12",
					source: single ? "白カード" : "登録カード2枚",
					version: single ? 3 : 0,
					complete: false,
					cardId: single ? white : undefined,
					entries: single
						? [{ day: "2025-12-01", key: "c".repeat(64), shop: "架空店", yen: 1000 }]
						: [],
				},
				previous: null,
				average: null,
				shops: [],
				cards: single ? [cards[1]] : cards,
				total: single ? 1000 : 4000,
			},
		});
	});
	await page.goto("/app/?view=assets");
	await tab(page, "家計");
	await page.getByRole("button", { name: /カード利用分析/ }).click();
	await expect(page.getByText(/4,000円/).first()).toBeVisible();
	await expect(page.getByLabel("利用明細CSV")).toHaveCount(0);
	const select = page.getByLabel("対象カード");
	await select.selectOption("new");
	await expect(page.getByLabel(/カードの呼び名/)).toHaveValue("");
	await select.selectOption(white);
	await page.getByText("明細を確認・CSVを追加").click();
	await expect(page.getByLabel(/カードの呼び名/)).toHaveValue("白カード");
	await page.getByText(/月末までの利用/).click();
	page.once("dialog", (d) => d.accept());
	await page.getByRole("button", { name: "選択した明細を保存" }).click();
	await expect
		.poll(() => saved)
		.toMatchObject({
			cardId: white,
			source: "白カード",
			version: 3,
			complete: true,
			entries: [{ yen: 1000 }],
		});
});
