import { readFile } from "node:fs/promises";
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

test("family views keep schedules, assignments, lists and collections separate", async ({
	page,
}, info) => {
	await page.clock.setFixedTime(date + 9 * hour);
	const data = {
		reminders,
		spaces: { items: [], documents: [], more: false },
		recurring: reminders.filter((r) => r.recurring),
		jobs: [
			{
				goal: "架空の展示の開催情報",
				status: "scheduled",
				remaining: 2,
				next: date + day,
				checked: date,
				last: "新しい情報はありません。",
				document: {
					key: "00000000-0000-4000-8000-000000000000",
					version: 2,
					markdown: "## 展示の候補\n- 架空展\n<img src=x>",
				},
				history: [{ at: date, outcome: "quiet" }],
			},
		],
		tasks: [
			{
				title: "旅行の荷造り",
				status: "active",
				recurrence: "単発",
				members: [
					{ name: "ハル", pending: 1, dueAt: date + 8 * hour },
					{ name: "ナツ", pending: 0, dueAt: null },
				],
			},
			{
				title: "ベランダの掃除",
				status: "active",
				recurrence: "毎週",
				members: [{ name: "ナツ", pending: 0, dueAt: date + day + 10 * hour }],
			},
			{
				title: "花の水やり",
				status: "paused",
				recurrence: "毎日",
				members: [{ name: "ハル", pending: 0, dueAt: date + 18 * hour }],
			},
		],
		lists: [
			{
				name: "買い物",
				items: [
					{ text: "牛乳", note: "1リットル" },
					{ text: "トマト", note: "" },
					{ text: "パン", note: "朝食用" },
				],
			},
			{ name: "行きたい場所", items: [{ text: "水族館", note: "イルカショー" }] },
		],
		collections: {
			today: "2026-05-16",
			validFrom: "2026-04-01",
			validThrough: "2027-03-31",

			rules: [
				{ weekday: 6, label: "古紙", weeks: [1, 3] },
				{ weekday: 2, label: "びん・缶" },
			],
			days: [
				{ date: "2026-05-16", labels: ["古紙"] },
				{ date: "2026-05-19", labels: ["びん・缶"] },
				{ date: "2026-05-26", labels: [] },
			].map((d) => ({ ...d, unconfirmed: false })),
		},
	};
	for (const [key, value] of Object.entries(data))
		await page.route(`**/app/api/${key}`, (route) => route.fulfill({ json: { [key]: value } }));
	await page.goto("/app/");
	for (const [label, key, expected] of [
		["定期通知", "recurring", "朝の散歩"],
		["タスク", "tasks", "未完了 1件"],
		["おしごと", "jobs", "架空の展示の開催情報"],
		["リスト", "lists", "1リットル"],
		["ごみ", "collections", "収集なし"],
	] as const) {
		if (key === "jobs" || key === "lists") {
			const group = key === "jobs" ? "くろひつじ" : "暮らし";
			await page.getByRole("link", { name: group }).click();
			await expect(page.getByRole("navigation", { name: group })).toBeVisible();
			await expect(page.getByRole("link", { name: "タスク" })).toHaveCount(0);
		}
		await page.getByRole("link", { name: label, exact: true }).click();
		await expect(page.getByText(expected, { exact: true })).toBeVisible();
		await expect(page.getByText("ピアノの発表会に出発")).toHaveCount(0);
		await expect(page).toHaveURL(new RegExp(`view=${key}`));
		expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
			true,
		);
		await page.screenshot({ path: info.outputPath(`${key}.png`), fullPage: true });
		const violations = (
			await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze()
		).violations;
		expect(violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([]);
		if (key === "jobs") {
			await page.getByText("資料を開く（第2版）").click();
			await expect(page.getByRole("heading", { name: "展示の候補" })).toBeVisible();
			await expect(page.getByText("<img src=x>")).toBeVisible();
			await page.getByText("実行履歴").click();
			await expect(page.getByText("通知なし")).toBeVisible();
		}
		if (key === "lists") {
			await page.getByText("行きたい場所").click();
			await expect(page.getByText("イルカショー")).toBeVisible();
		}
	}
	await expect(page.getByText("第1・3土曜日")).toBeVisible();
	await page.reload();
	await expect(page.getByText("収集なし")).toBeVisible();
	await page.goBack();
	await expect(page.getByText("1リットル")).toBeVisible();
});
test("opens only the latest revision from a LINE document link", async ({ page }) => {
	const key = "00000000-0000-4000-8000-000000000001";
	let requested: string | undefined;
	await page.route("**/app/api/jobs", (route) => {
		requested = route.request().headers()["x-family-document"];
		return route.fulfill({
			json: {
				jobs: [2, 1].map((version) => ({
					goal: "比較",
					status: "completed",
					next: null,
					remaining: 0,
					history: [],
					checked: date,
					last: "",
					document: { key, version, markdown: `候補一覧 ${version}` },
				})),
			},
		});
	});
	await page.goto(`/app/?view=jobs#doc-${key}`);
	await expect(page.getByText("候補一覧 2")).toBeVisible();
	await expect(page.getByText("候補一覧 1")).toBeHidden();
	expect(requested).toBe(key);
});

test("reports format legacy results without loading embedded content", async ({ page }, info) => {
	const key = "00000000-0000-4000-8000-000000000003";
	const markdown = [
		"受付の前に、必要な書類を揃えましょう。",
		"## 事前の確認",
		"- **参加申込書（窓口）**：前日までに提出します。",
		"- **本人確認書類**：当日お持ちください。",
		"",
		"| 項目 | 期限 | 申請先 |",
		"| --- | --- | --- |",
		"| 参加申込書 | 前日 | 窓口 |",
		"",
		"[参考資料](https://example.org/info)",
		"",
		"[危険](javascript:alert(1)) ![図](https://example.org/private.png)",
		"",
		"<img src=x>",
	].join("\n");
	const job = {
		goal: "展示会の手続きを確認する",
		status: "completed",
		next: null,
		remaining: 0,
		history: [],
		checked: date,
		last: "**以前の結果**",
	};
	await page.route("**/app/api/jobs", (route) =>
		route.fulfill({
			json: {
				jobs: [
					{
						...job,
						document: { key, version: 1, markdown },
					},
					job,
				],
			},
		}),
	);
	await page.goto(`/app/?view=jobs#doc-${key}`);
	const report = page.locator("details article");
	await expect(report.locator("li strong")).toHaveText(["参加申込書（窓口）", "本人確認書類"]);
	await expect(report.getByRole("cell", { name: "前日" })).toBeVisible();
	await expect(report.getByRole("link")).toHaveAttribute("href", "https://example.org/info");
	await expect(report.locator("img")).toHaveCount(0);
	await expect(report).toContainText("<img src=x>");
	await expect(page.locator("strong", { hasText: "以前の結果" })).toBeVisible();
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
	await page.getByRole("button", { name: "ダークモードに切り替え" }).click();
	await page.screenshot({ path: info.outputPath("report.png"), fullPage: true });

	await page.getByText("資料を保存").first().click();
	async function download(name: string) {
		const saving = page.waitForEvent("download");
		await page.getByRole("button", { name, exact: true }).click();
		return readFile(await (await saving).path(), "utf8");
	}
	expect(await download("Markdown")).toBe(markdown);
	const html = await download("HTML");
	expect(html).toContain("<strong>参加申込書（窓口）</strong>");
	expect(html).not.toMatch(/<img|javascript:|<script/i);
	const data = JSON.parse(await download("JSON"));
	expect(data).toMatchObject({
		markdown,
		version: 1,
		tables: [
			[
				["項目", "期限", "申請先"],
				["参加申込書", "前日", "窓口"],
			],
		],
	});
	expect(data).not.toHaveProperty("key");
});

test("finished reminders align the date, time and wrapped title in dark mode", async ({
	page,
}, info) => {
	await page.clock.setFixedTime(date + 9 * hour);
	const finished = [
		{
			...once,
			title: "展示会に向けてチケットと案内状を準備して出発する",
			notificationAt: date - day + 18.5 * hour,
		},
		{ ...once, title: "図書館の本を返す", notificationAt: date - 2 * day + 7 * hour },
		{ ...once, title: "花の水やり", notificationAt: date - 3 * day + 12 * hour },
	].map((row) => ({ ...row, status: "done" }));
	await page.route("**/app/api/reminders", (route) =>
		route.fulfill({ json: { reminders: finished } }),
	);
	await page.goto("/app/");
	await page.getByRole("button", { name: "終了", exact: false }).click();
	await page.getByRole("button", { name: "ダークモードに切り替え" }).click();
	const times = page.locator("main ol time");
	await expect(times).toHaveText(["18:30", "07:00", "12:00"]);
	const dateBox = await page.locator("main h2 time").first().boundingBox();
	const clockBox = await times.first().boundingBox();
	const titleBox = await page.getByText(/展示会に向けて/).boundingBox();
	if (!dateBox || !clockBox || !titleBox) throw Error("Missing timeline");
	expect(clockBox.x).toBeLessThan(dateBox.x + dateBox.width);
	expect(clockBox.y).toBeGreaterThan(dateBox.y);
	expect(titleBox.y).toBeGreaterThan(clockBox.y);
	expect(titleBox.x).toBe(clockBox.x);
	await page.screenshot({ path: info.outputPath("finished.png"), fullPage: true });
});

test("moves between a space, a pinned edition and its own run", async ({ page }, info) => {
	const key = "00000000-0000-4000-8000-000000000001";
	const space = { ref: "a".repeat(32), title: "週末のお出かけ" };
	const versions = [2, 1].map((version) => ({
		version,
		ref: String(version).repeat(32),
		checked: date + version * hour,
		goal: version === 1 ? "展示会を比較" : "料金を追加",
	}));
	await page.route("**/app/api/spaces", (route) =>
		route.fulfill({
			json: {
				spaces:
					route.request().headers()["x-family-space"] === space.ref
						? {
								selected: space,
								items: [],
								documents: [{ key, title: "展示会を比較", version: 2, checked: date }],
								more: false,
							}
						: { items: [{ ...space, count: 1, pending: 0 }], documents: [], more: false },
			},
		}),
	);
	await page.route("**/app/api/jobs", (route) => {
		const h = route.request().headers();
		if (!h["x-family-run"] && !h["x-family-document"]) {
			const ref = "1".repeat(32);
			return route.fulfill({
				json: {
					jobs: [
						{
							goal: "展示会を比較",
							status: "completed",
							ref,
							checked: date,
							next: null,
							remaining: 0,
							last: "",
							history: [],
							published: { key, version: 1, ref },
						},
					],
				},
			});
		}
		const run = h["x-family-run"];
		const version = run ? 1 : Number(h["x-family-version"] ?? 2);
		const edition = versions.find((v) => v.version === version);
		if (
			!edition ||
			(run && run !== edition.ref) ||
			(!run && h["x-family-document"] !== key) ||
			(h["x-family-version"] && h["x-family-revision"] !== edition.ref)
		)
			return route.fulfill({ status: 404 });
		const markdown = version === 1 ? "## 最初の比較" : "## 料金を含む比較";
		const job = {
			...edition,
			space,
			edition,
			status: "completed",
			next: null,
			remaining: 0,
			last: markdown,
			history: [],
			document: { key, version, markdown },
		};
		return route.fulfill({
			json: run
				? { jobs: [{ ...job, events: [{ at: date, outcome: "reported", body: markdown }] }] }
				: {
						jobs: [job],
						versions,
						latest: 2,
						previous: version === 2 ? "## 最初の比較" : undefined,
					},
		});
	});
	await page.goto("/app/?view=jobs");
	await page.getByRole("link", { name: "資料を読む（第1版）" }).click();
	await expect(page.getByRole("heading", { name: "最初の比較" })).toBeVisible();
	await expect(page.getByRole("link", { name: "スペース", exact: true })).toHaveAttribute(
		"aria-current",
		"page",
	);
	await page.goto("/app/?view=spaces");
	await page.getByRole("link", { name: /週末のお出かけ/ }).click();
	await page.getByRole("link", { name: /展示会を比較/ }).click();
	await expect(page.getByRole("heading", { name: "料金を含む比較" })).toBeVisible();
	await page.getByText(/第1版からの変更/).click();
	await expect(page.getByText("## 最初の比較")).toBeVisible();
	await page.getByRole("link", { name: /第1版/ }).click();
	await expect(page.getByText(`資料復元 #${key.slice(0, 8)} 1`)).toBeVisible();
	await expect(page.getByRole("heading", { name: "最初の比較" })).toBeVisible();
	await expect(page.getByText("料金を含む比較")).toHaveCount(0);
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
	await page.screenshot({ path: info.outputPath("edition.png"), fullPage: true });
	await page.getByRole("link", { name: "この版の実行履歴" }).click();
	await page.getByRole("link", { name: "第1版を読む" }).click();
	await page.getByRole("link", { name: "最新版を読む" }).click();
	await expect(page.getByRole("heading", { name: "料金を含む比較" })).toBeVisible();
});

test("opens pending jobs, unfiled documents and related spaces from a conversation", async ({
	page,
}, info) => {
	const space = { ref: "e".repeat(32), title: "週末の旅", count: 0, pending: 1 };
	const topic = { ref: "a".repeat(32), title: "京都の旅行", updated: date, count: 1 };
	const run = { ref: "b".repeat(32), goal: "宿泊先を調べる" };
	const doc = {
		key: "12345678-1234-1234-1234-123456789012",
		title: "行程表",
		version: 1,
		checked: date,
		space: null,
	};
	await page.route("**/app/api/spaces", (route) => {
		const h = route.request().headers();
		if (h["x-family-space"] === space.ref && h["x-family-catalog"] === "overview") {
			const overview = {
				active: [{ ...run, next: date + day, pending: 1 }],
				events: [
					{
						title: "行程表を作成",
						at: date,
						outcome: "reported",
						run: run.ref,
						key: doc.key,
						version: 1,
						revision: "a".repeat(32),
					},
					{
						title: "スペースを作成",
						at: date - hour,
						outcome: "created",
						run: null,
						key: null,
						version: null,
						revision: null,
					},
				],
			};
			return route.fulfill({
				json: { spaces: { selected: space, items: [], documents: [doc], overview, more: false } },
			});
		}
		if (h["x-family-space"] === space.ref && h["x-family-catalog"]) {
			const scoped =
				h["x-family-catalog"] === "jobs"
					? {
							jobs: [
								{
									...run,
									status: "scheduled",
									remaining: 1,
									next: date,
									checked: null,
									last: "",
									history: [],
									topic: topic.ref,
								},
							],
						}
					: { topics: [topic] };
			return route.fulfill({
				json: { spaces: { selected: space, items: [], documents: [], more: false, ...scoped } },
			});
		}
		const spaces = h["x-family-space"]
			? { selected: space, pending: [run], items: [], documents: [], more: false }
			: h["x-family-catalog"]
				? { items: [], documents: [doc], more: false }
				: { items: [space], documents: [], more: false };
		return route.fulfill({ json: { spaces } });
	});
	await page.route("**/app/api/topics", (route) => {
		const detail = route.request().headers()["x-family-topic"] === topic.ref;
		const topics = detail
			? {
					items: [],
					selected: { ...topic, summary: "週末の予定を相談中" },
					jobs: [{ ...run, space: space.title, spaceRef: space.ref, document: null }],
					messages: [
						{ role: "user", at: date, text: "朝に出発したい" },
						{
							role: "assistant",
							at: date + 1000,
							text: "駅で待ち合わせましょう。",
							sources: ["タスク"],
						},
					],
					more: false,
				}
			: { items: [topic], jobs: [], messages: [], more: false };
		return route.fulfill({ json: { topics } });
	});
	await page.goto("/app/?view=spaces");
	await expect(page.getByRole("link", { name: "くろひつじ" })).toHaveAttribute(
		"aria-current",
		/^(true|page)$/,
	);
	await expect(page.getByRole("link", { name: "スペース", exact: true })).toHaveAttribute(
		"aria-current",
		"page",
	);
	await page.getByRole("link", { name: /週末の旅/ }).click();
	await expect(page.getByRole("heading", { name: "活動履歴" })).toBeVisible();
	await expect(page.getByRole("link", { name: "第1版を読む" })).toHaveAttribute(
		"href",
		new RegExp(`doc-${doc.key}\\.1\\.a{32}$`),
	);
	await expect(page.getByText("進行中のおしごと")).toBeVisible();
	await page.screenshot({ path: info.outputPath("space-overview.png"), fullPage: true });
	expect(
		(await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze())
			.violations,
	).toEqual([]);
	await page.getByRole("link", { name: "スペース一覧" }).click();
	await page.getByRole("link", { name: "すべての資料" }).click();
	await expect(page.getByText("未分類")).toBeVisible();
	await page.screenshot({ path: info.outputPath("documents.png"), fullPage: true });
	await expect(page.getByRole("link", { name: /行程表/ })).toHaveAttribute(
		"href",
		new RegExp(`doc-${doc.key}`),
	);
	await page.getByRole("link", { name: "会話", exact: true }).click();
	await page.getByRole("link", { name: /京都の旅行/ }).click();
	await expect(page.getByText("週末の予定を相談中")).toBeVisible();
	await expect(page.getByText("朝に出発したい")).toBeVisible();
	await expect(page.getByText("駅で待ち合わせましょう。")).toBeVisible();
	await expect(page.getByText(/回答時に参照.*タスク/)).toBeVisible();
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
	await page.screenshot({ path: info.outputPath("topic.png"), fullPage: true });
	expect(
		(await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze())
			.violations,
	).toEqual([]);
	await page.getByRole("link", { name: "週末の旅" }).click();
	await expect(page.getByText("保存待ち")).toBeVisible();
	await expect(page.getByRole("link", { name: run.goal })).toHaveAttribute(
		"href",
		new RegExp(`run-${run.ref}`),
	);
	const tabs = page.getByRole("navigation", { name: "スペース内" });
	await tabs.getByRole("link", { name: "おしごと" }).click();
	await expect(page.getByRole("heading", { name: run.goal })).toBeVisible();
	await expect(page.getByRole("link", { name: "元の会話" })).toHaveAttribute(
		"href",
		new RegExp(topic.ref),
	);
	await tabs.getByRole("link", { name: "会話" }).click();
	await page.reload();
	await expect(page.getByText(/関連するおしごと 1件/)).toBeVisible();
	await expect(tabs.locator('[aria-current="page"]')).toHaveCount(1);
	await page.screenshot({ path: info.outputPath("space.png"), fullPage: true });
	await page.getByRole("link", { name: /京都の旅行/ }).click();
	await expect(page.getByText("朝に出発したい")).toBeVisible();
});
