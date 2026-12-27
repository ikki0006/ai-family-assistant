import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
test("personal calendar settings are private by default and require consent to share", async ({
	page,
}, info) => {
	const item = { ref: "example", label: "プライベート", sharing: "off", version: 1 };
	const events = [
		{
			title: "図書館で本を返す",
			start: "2027-01-06 10:00",
			endExclusive: "2027-01-06 10:30",
			allDay: false,
		},
	];
	await page.clock.setFixedTime(new Date("2027-01-06T00:00:00Z"));
	await page.route("**/app/api/reminders", (r) => r.fulfill({ json: { reminders: [] } }));
	await page.route("**/app/api/calendar", async (r) => {
		if (r.request().method() === "GET")
			return r.fulfill({
				json: {
					providers: { google: true },
					profiles: [{ ref: "self", names: ["テスト"], pending: [], status: "self" }],
					linkCode: null,
					name: "テスト",
					accounts: [
						{ ref: "account", email: "example@example.invalid", writable: true, calendars: [item] },
					],
				},
			});
		const data = r.request().postDataJSON();
		expect(r.request().headers()["x-calendar-request"]).toBe("1");
		if (data.type === "events") return r.fulfill({ json: { events, truncated: false } });
		if (data.type === "share") {
			item.sharing = data.sharing;
			item.version++;
		}
		if (data.type === "write")
			events.push({ ...(events[0] as (typeof events)[number]), title: data.title });
		return r.fulfill({ json: { ok: true } });
	});
	await page.goto("/app/");
	await page.getByRole("link", { name: "カレンダー設定" }).click();
	await page.getByRole("link", { name: "マイカレンダーを開く" }).click();
	const selector = page.getByRole("combobox");
	await expect(selector).toHaveValue("off");
	await expect(page.getByText("予定を見る")).toHaveCount(0);
	page.once("dialog", (d) => d.dismiss());
	await selector.selectOption("details");
	await expect(selector).toHaveValue("off");
	await selector.selectOption("private");
	await page.getByRole("button", { name: "予定を見る" }).click();
	await expect(page.getByText("図書館で本を返す")).toBeVisible();
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
	await page.screenshot({ path: `test-results/calendar-${info.project.name}.png`, fullPage: true });
	expect((await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id)).toEqual([]);
	await page.getByRole("button", { name: "予定を追加" }).click();
	await page.getByLabel("予定名", { exact: true }).fill("架空の予定");
	page.once("dialog", (d) => d.accept());
	await page.getByRole("button", { name: "保存", exact: true }).click();
	await expect(page.getByText("架空の予定")).toBeVisible();
});

test("family settings overlay keeps the current page, shows remembered people and confirms the selected profile", async ({
	page,
}, info) => {
	const profiles = [
		{ ref: "a", names: ["テスト太郎", "たろう"], pending: [], status: "linked" },
		{ ref: "b", names: [], pending: ["はな"], status: "available" },
		{ ref: "c", names: ["じろう"], pending: [], status: "available" },
	];
	let name: string | null = null;
	await page.route("**/app/api/reminders", (r) => r.fulfill({ json: { reminders: [] } }));
	await page.route("**/app/api/calendar", async (r) => {
		if (r.request().method() === "POST") {
			expect(r.request().postDataJSON()).toEqual({ type: "link", ref: "b" });
			name = "はな";
			profiles[1] = { ref: "b", names: ["はな"], pending: [], status: "self" };
			return r.fulfill({ json: { ok: true } });
		}
		return r.fulfill({
			json: { profiles, name, accounts: [], linkCode: null, providers: { google: true } },
		});
	});
	await page.goto("/app/?view=reminders");
	const gear = page.getByRole("link", { name: "カレンダー設定" });
	await gear.click();
	const panel = page.getByRole("dialog", { name: "設定" });
	await expect(panel.getByText("確認待ち", { exact: true })).toBeVisible();
	await expect(panel.getByText("連携済み", { exact: true })).toBeVisible();
	await expect(
		panel.getByRole("listitem").filter({ hasText: "テスト太郎" }).getByRole("button"),
	).toHaveCount(0);
	await expect(panel.getByRole("button", { name: "自分として登録" })).toHaveCount(1);
	expect(await panel.evaluate((d) => d.scrollWidth <= d.clientWidth)).toBe(true);
	await page.screenshot({ path: `test-results/settings-${info.project.name}.png` });
	expect((await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id)).toEqual([]);
	await page.keyboard.press("Escape");
	await expect(panel).toHaveCount(0);
	await expect(page).toHaveURL(/view=reminders$/);
	await gear.click();
	page.once("dialog", (d) => d.dismiss());
	await panel.getByText("呼び名を確定して登録").click();
	await expect(panel.getByText("Googleと連携")).toHaveCount(0);
	page.once("dialog", (d) => d.accept());
	await panel.getByText("呼び名を確定して登録").click();
	await expect(panel.getByRole("button", { name: "Googleと連携", exact: true })).toBeVisible();
	await panel.getByRole("button", { name: "設定を閉じる" }).click();
	await expect(panel).toHaveCount(0);
	await gear.click();
	await page.goBack();
	await expect(panel).toHaveCount(0);
});

test("new members request a code and can distinguish matching names before linking", async ({
	page,
}) => {
	let phase = 0;
	await page.route("**/app/api/calendar", async (r) => {
		if (r.request().method() === "POST") {
			expect(r.request().postDataJSON()).toEqual({ type: "issueCode", name: "テスト" });
			phase = 1;
			return r.fulfill({ json: { ok: true } });
		}
		const profiles =
			phase === 2
				? [true, false].map((matched) => ({
						ref: String(matched),
						names: ["テスト"],
						pending: [],
						status: "available",
						matched,
						ambiguous: true,
					}))
				: [];
		const linkCode =
			phase === 1 ? { code: "456789", name: "テスト", expires: Date.now() + 600000 } : null;
		return r.fulfill({
			json: { profiles, name: null, accounts: [], linkCode, providers: { google: true } },
		});
	});
	await page.goto("/app/?view=calendar");
	await page.getByText("名前がない・同じ名前の人がいる場合").click();
	await page.getByLabel("自分の呼び名").fill("テスト");
	await page.getByText("連携コードを発行").click();
	await expect(page.getByText("連携 456789")).toBeVisible();
	phase = 2;
	await page.getByRole("button", { name: "更新" }).click();
	await expect(page.getByText("コード一致")).toBeVisible();
	await expect(page.getByRole("button", { name: "自分として登録" })).toHaveCount(1);
	await expect(page.getByText("連携 456789")).toHaveCount(0);
});

test("Google callback explains the next step without echoing OAuth values", async ({ page }) => {
	await page.route("**/app/api/calendar", (r) =>
		r.fulfill({
			json: {
				providers: { google: true },
				profiles: [],
				name: "テスト",
				accounts: [],
				linkCode: null,
			},
		}),
	);
	for (const [hash, hint] of [
		["failed-scope", "カレンダーの権限が足りません"],
		["failed-api-disabled", "Google Calendar APIが無効です"],
		["failed-key", "CALENDAR_TOKEN_KEY"],
		["failed-private-value", "Googleとの連携に失敗しました"],
	] as const) {
		await page.goto(`/app/?view=calendar#${hash}`);
		await expect(page.getByRole("status")).toContainText(hint);
		await expect(page.locator("body")).not.toContainText("private-value");
		await expect(page.getByRole("button", { name: "Googleと連携", exact: true })).toBeEnabled();
		expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
			true,
		);
		await page.goto("about:blank");
	}
});
