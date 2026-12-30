// Only these fixed programs are sent to Browser Run. No request data or account identifiers.
export const publicEntries = String.raw`async ({ browser }) => {
  async function check(url, label, origin, title) {
    const context = await browser.newContext();
    let stage = "unavailable";
    try {
      const page = await context.newPage();
      const response = await page.goto(url, {waitUntil: "domcontentloaded", timeout: 15000});
      if (!response?.ok() || new URL(page.url()).origin !== new URL(url).origin) return stage;
      stage = "homepage";
      const link = page.locator("a:visible").filter({hasText: label}).first();
      await link.click({timeout: 5000, noWaitAfter: true});
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline) {
        for (const tab of context.pages()) {
          if (new URL(tab.url()).origin !== origin) continue;
          if (title.test(await tab.title().catch(() => ""))) return "login";
        }
        await new Promise(resolve => setTimeout(resolve, 350));
      }
    } catch {
      // Report only the last verified step. Never return bank URLs or page contents.
    } finally {
      await context.close();
    }
    return stage;
  }
  const [paypay, resona] = await Promise.all([
    check("https://www.paypay-bank.co.jp/", /^\s*ログイン\s*$/, "https://login.paypay-bank.co.jp", /^ログイン\s*-\s*PayPay銀行/),
    check("https://www.resonabank.co.jp/direct/", /マイゲートログイン/, "https://ib.resonabank.co.jp", /マイゲートログイン.*ID入力/),
  ]);
  return {paypay, resona};
}`;

// The demo runs in a separate, fresh session. It contains no network resources or inputs.
export const demo = `async ({page, context}) => {
  if (page.url() !== "about:blank") throw Error("Expected fresh tab");
  await page.setViewportSize({width: 390, height: 640});
  await page.setContent(\`
    <meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">
    <title>くろひつじ 操作テスト</title>
    <style>
      body{font:17px/1.7 sans-serif;background:#10251f;color:#f0fff9;padding:22px}
      h1{font-size:24px} summary{background:#a7e6cb;color:#12362a;cursor:pointer;padding:14px;border-radius:16px}
      strong{display:block;font-size:26px;margin-top:20px}
    </style>
    <h1>くろひつじ 操作テスト</h1>
    <p>架空の口座です。銀行には接続していません。</p>
    <details><summary>サンプル残高を見る</summary>
      <strong>123,456 円</strong>
      操作できました。タブを閉じて資産画面に戻ってください。
    </details>
  \`);
  const cdp = await context.newCDPSession(page);
  const view = await cdp.send("Cloudflare.getLiveView", {mode: "tab", expiresInMs: 60000});
  return {url: view.devtoolsFrontendUrl};
}`;
