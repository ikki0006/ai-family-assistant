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
					providers: { line: true, google: true },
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
