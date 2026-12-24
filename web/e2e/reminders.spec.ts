import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

const once = { status: "active", eventAt: null, recurrence: "単発", recurring: false };
const recurring = { ...once, recurrence: "毎週", recurring: true };
const day = 86400000;
const date = Date.parse("2026-05-16T00:00:00+09:00");
const hour = 3600000;
const reminders = [
	{
		...once,
		title: "ピアノの発表会に出発",
		notificationAt: date + 10 * hour,
		eventAt: date + 11 * hour,
	},
	{ ...recurring, title: "図書館の本を返す", notificationAt: date + 15 * hour },
	{ ...once, title: "クリーニングの受け取り", notificationAt: date + 18.5 * hour },
	{ ...recurring, title: "観葉植物の水やり", notificationAt: date + day + 8 * hour },
	{ ...once, title: "宅配便の受け取り", notificationAt: date + day + 12 * hour },
	{ ...recurring, status: "paused", title: "朝の散歩", notificationAt: date + 7 * hour },
	{ ...once, status: "done", title: "チケットの予約", notificationAt: date - 2 * day },
];
test("family schedule works on mobile and desktop", async ({ page }, info) => {
	await page.clock.setFixedTime(date + 9 * hour);
	await page.route("**/app/api/reminders", (route) => route.fulfill({ json: { reminders } }));
	await page.goto("/app/");
	const next = page.getByRole("region", { name: "次の通知" });
	await expect(next).toContainText("10:00");
	await expect(next).toContainText("11:00 開始");
	await expect(page.getByText("明日", { exact: false })).toBeVisible();
	await expect(page.locator("img")).toHaveCount(2);
	const logo = page.locator("header img");
	await expect(logo).toHaveAttribute("src", /\/face-.*\.webp$/);
	expect(await page.locator('link[rel="icon"]').getAttribute("href")).toBe(
		await logo.getAttribute("src"),
	);
	await expect(next.locator("img")).toHaveAttribute("src", /\/welcome-.*\.webp$/);
	await expect
		.poll(() => page.evaluate(() => Array.from(document.images).every((i) => i.naturalWidth > 0)))
		.toBe(true);
	await page.screenshot({ path: info.outputPath("reminders.png"), fullPage: true });
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
	const violations = (
		await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze()
	).violations;
	expect(violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([]);
	await page.getByRole("button", { name: "停止中", exact: false }).click();
	await expect(page.getByText("朝の散歩")).toBeVisible();
	await page.getByRole("button", { name: "終了", exact: false }).click();
	await expect(page.getByText("チケットの予約")).toBeVisible();
	await page.getByRole("button", { name: "通知予定", exact: false }).click();
	await page.getByRole("button", { name: "検索" }).click();
	await page.getByRole("searchbox").fill("図書");
	await expect(page.getByText("図書館の本を返す")).toBeVisible();
	await expect(next).toBeHidden();
	await page.getByRole("button", { name: "検索を閉じる" }).click();
	await page.getByRole("button", { name: "ダークモードに切り替え" }).click();
	await expect(page.locator("html")).toHaveClass("dark");
});
test("clears the list on access expiry and handles empty results", async ({ page }) => {
	let status = 200;
	await page.route("**/app/api/reminders", (route) =>
		route.fulfill({ status, json: { reminders: [] } }),
	);
	await page.goto("/app/");
	await expect(page.getByText(/次の通知をLINE/)).toBeVisible();
	await expect(page.locator("main img")).toHaveAttribute("src", /\/default-.*\.webp$/);
	status = 403;
	await page.getByRole("button", { name: "更新" }).click();
	await expect(page.getByRole("alert")).toContainText("ログイン");
	await expect(page.getByRole("alert").locator("img")).toHaveAttribute("src", /\/sorry-.*\.webp$/);
	await expect(page.getByText(/次の通知をLINE/)).toBeHidden();
});

test("switches from checking to finished when only past reminders exist", async ({ page }) => {
	const mascot = page.locator("main img");
	await page.route("**/app/api/reminders", async (route) => {
		await expect(page.getByText("読み込み中…")).toBeVisible();
		await expect(mascot).toHaveAttribute("src", /\/thinking-.*\.webp$/);
		await route.fulfill({ json: { reminders: reminders.filter((r) => r.status === "done") } });
	});
	await page.goto("/app/");
	await expect(page.getByText(/次の通知をLINE/)).toBeVisible();
	await expect(mascot).toHaveAttribute("src", /\/success-.*\.webp$/);
});
