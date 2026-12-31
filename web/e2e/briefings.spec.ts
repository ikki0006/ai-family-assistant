import { expect, test } from "@playwright/test";
test("changes family timing and initiative from the settings dialog", async ({ page }, info) => {
	let settings = {
		version: 0,
		morning: true,
		morningAt: "08:00",
		evening: false,
		eveningAt: "21:00",
		level: "standard",
		limit: 2,
		conversations: true,
		autoImprove: true,
		preparation: true,
		quietFrom: "22:00",
		quietTo: "08:00",
	};
	await page.route("**/api/reminders", (r) => r.fulfill({ json: { reminders: [] } }));
	await page.route("**/api/calendar", (r) => r.fulfill({ status: 503 }));
	await page.route("**/api/briefings", (r) => {
		if (r.request().method() === "POST") {
			expect(r.request().headers()["x-family-request"]).toBe("1");
			settings = { ...r.request().postDataJSON(), version: settings.version + 1 };
			return r.fulfill({ json: { ok: true } });
		}
		return r.fulfill({
			json: {
				settings,
				stats: {
					areas: [{ area: "search", label: "Web検索", handled: 4, silent: 1, unused: 2 }],
					analysis: settings.version === 0 ? null : { evaluated: 4, missed: 1 },
					secretary: {
						inferenceTurns: 20,
						inferenceCalls: 46,
						retryCalls: 6,
						heavyTurns: 2,
						retriedTurns: 4,
						recoveredTurns: 3,
						contextMisses: 2,
						initiativeMisses: 3,
						completed: 4,
						verified: 2,
						replanned: 1,
						failed: 0,
						incomplete: 4,
						insufficient: 1,
						malformed: 1,
						disallowed: 1,
						exhausted: 0,
						dismissed: 0,
					},
					total: 11,
					plain: 3,
					bundled: 1,
					disabled: 0,
					rejected: 3,
					rejectionDays: 2,
					weatherRejected: 1,
					otherRejected: 1,
					unknownReason: 0,
					scheduled: 4,
					extra: 2,
					proposals: 3,
					helpful: 2,
					later: 0,
					dismiss: 0,
					skipped: 5,
					empty: 1,
					calendarMissing: 1,
					filtered: 1,
					suppressed: 2,
					unavailable: 0,
					stale: 1,
					matched: 1,
					unmatched: 2,
					failed: 0,
					declined: 2,
					uncertain: 0,
					comparison: {
						active: "aa001122",
						minimum: 10,
						status: "small",
						current: {
							release: "aa001122",
							evaluated: 3,
							missed: 1,
							pending: 1,
							unknown: 0,
							confirmations: 2,
							dismissed: 1,
							calls: 6,
							priced: 5,
							nanoUsd: 12300000,
							unmetered: 0,
						},
						previous: {
							release: "bb001122",
							evaluated: 10,
							missed: 4,
							pending: 0,
							unknown: 0,
							confirmations: 4,
							dismissed: 0,
							calls: 18,
							priced: 18,
							nanoUsd: 29000000,
							unmetered: 0,
						},
					},
					review: {
						requests: 8,
						missed: 3,
						silent: 1,
						plain: 2,
						pending: 2,
						uncertain: 1,
						confirmations: 2,
						helpful: 1,
						later: 0,
						dismiss: 0,
						quoted: 2,
						registered: 1,
					},
				},
			},
		});
	});
	await page.goto("/app/?settings=family");
	const panel = page.getByRole("dialog");
	await panel.getByRole("button", { name: /くろひつじの声かけ/ }).click();
	await expect(panel.getByLabel("朝の配信時刻")).toHaveValue("08:00");
	await expect(panel.getByText(/改善相談の対象になった送信拒否の日数/)).toContainText(
		"内訳不明 1回",
	);
	await panel.getByText("家族の拠点と最寄り駅").click();
	await panel.getByLabel("市区町村").fill("架空市");
	await panel.getByLabel("最寄り駅（駅まで入力）").fill("架空駅");
	await panel.getByLabel("徒歩分数（任意）").fill("12");
	await panel.getByLabel("天気の提案エリア").selectOption("home");
	await panel.getByLabel("天気の提案エリア").selectOption("tokyo");
	await expect(panel).toContainText("評価できる支出の追加質問はまだありません");
	await panel.getByLabel("朝の配信時刻").fill("08:15");
	await panel.getByRole("radio", { name: /積極的/ }).check();
	await panel.getByLabel("追加の提案は1日").selectOption("3");
	const automation = panel.getByLabel("繰り返す対応漏れの修正案を自動で作る");
	await expect(automation).toBeChecked();
	await automation.uncheck();
	await panel.getByText("声かけ設定を保存").click();
	await expect(panel.getByText("家族の設定を保存しました。")).toBeVisible();
	await expect(automation).not.toBeChecked();
	expect(settings.autoImprove).toBe(false);
	await expect(panel.getByText("反応ボタン付きの提案 3件")).toBeVisible();
	await expect(panel).toContainText("まとめに提案を同梱 1通");
	await expect(panel).toContainText("反応率 67%");
	await panel.getByText("提案を見送った理由").click();
	await expect(panel).toContainText("重複・間隔などの制限 2回");
	await expect(panel).toContainText("予定と話題を照合した3回のうち、関連付けできたのは1回");
	await expect(panel).toContainText("支出の追加質問 4件中、再照会漏れの疑い 1件");
	await expect(panel).toContainText("LINEでAIを使った発言 20件");
	await expect(panel).toContainText("呼び出し 46回（うち再試行 6回）");
	await expect(panel).toContainText("再試行を除いて5回以上呼び出した発言 2件");
	await expect(panel).toContainText("AIの再試行があった会話 4件");
	await expect(panel).toContainText("再試行で通信が成功した会話 3件");
	const signals = panel.getByRole("region", { name: "返信からの推定" });
	await expect(signals).toContainText("伝えた情報の見落とし 2件");
	await expect(signals).toContainText("調査や提案の不足 3件");
	const features = panel.getByRole("region", { name: "機能別の振り返り" });
	await expect(features.getByRole("row", { name: /Web検索/ }).getByRole("cell")).toHaveText([
		"4",
		"1",
		"2",
	]);
	const jobs = panel.getByRole("region", { name: "おしごとの振り返り" });
	await expect(jobs).toContainText("検証済み 2件");
	await expect(jobs).toContainText("根拠不足 1件");
	await expect(jobs).toContainText("参照先の誤り 1件");
	await expect(jobs).toContainText("理由の記録なし 1件");
	await expect(jobs).toContainText("再計画したおしごと 1件");
	const review = panel.getByRole("region", { name: "単発リマインダーの振り返り" });
	await expect(review).toContainText("対応漏れの疑い 3件");
	await expect(review.getByText("繰り返し")).toHaveCount(1);
	await expect(review.getByText("説明のみ").locator("..")).toContainText("繰り返し");
	await expect(review.getByText("登録完了", { exact: true }).locator("..")).toContainText("1件");
	const comparison = panel.getByRole("region", { name: "配備版の比較" });
	await expect(comparison).toContainText("効果は未判定");
	await expect(comparison).toContainText("各版10件");
	await expect(comparison).toContainText("1 / 3");
	await expect(comparison).toContainText("4 / 10");
	await expect(comparison).toContainText("一部不明");
	await expect(comparison).toContainText("$0.02900");
	await comparison.scrollIntoViewIfNeeded();
	await comparison.screenshot({ path: `test-results/releases-${info.project.name}.png` });
	await review.scrollIntoViewIfNeeded();
	await page.screenshot({ path: `test-results/review-${info.project.name}.png` });
	expect(settings).toMatchObject({
		weather: "tokyo",
		weatherLinked: false,
		station: "架空駅",
		walkMinutes: 12,
		level: "active",
		limit: 3,
		morningAt: "08:15",
	});
	expect(await panel.evaluate((d) => d.scrollWidth <= d.clientWidth)).toBe(true);
	await panel.evaluate((d) => {
		d.scrollTop = 0;
	});
	const toggle = panel.getByRole("button", { name: /くろひつじの声かけ/ });
	await toggle.click();
	settings = { ...settings, version: 2, morningAt: "09:05" };
	await toggle.click();
	await expect(panel.getByLabel("朝の配信時刻")).toHaveValue("09:05");
	await page.screenshot({ path: `test-results/briefings-${info.project.name}.png` });
});

test("reads family rules separately from timing and calendar settings", async ({ page }) => {
	await page.route("**/api/reminders", (r) => r.fulfill({ json: { reminders: [] } }));
	await page.route("**/api/calendar", (r) => r.fulfill({ status: 503 }));
	await page.route("**/api/briefings/rules", (r) =>
		r.fulfill({
			json: {
				pauses: ["2030-01-01〜2030-01-03の「図書館」をお休みにします。"],
				purposes: ["2029-01以降の架空市場は食料品です。"],
			},
		}),
	);
	await page.goto("/app/?settings=family");
	const panel = page.getByRole("dialog");
	await panel.getByRole("button", { name: /家族で覚えた設定/ }).click();
	await expect(panel.getByText(/図書館/)).toBeVisible();
	await expect(panel.getByText(/2029-01以降/)).toBeVisible();
});
