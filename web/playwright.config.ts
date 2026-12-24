import { defineConfig } from "@playwright/test";
export default defineConfig({
	testDir: "./e2e",
	use: {
		baseURL: "http://127.0.0.1:4196",
		launchOptions: process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {},
	},
	projects: [
		{ name: "mobile", use: { viewport: { width: 390, height: 844 } } },
		{ name: "desktop", use: { viewport: { width: 1280, height: 900 } } },
	],
	webServer: {
		command:
			"node ../node_modules/vite/bin/vite.js preview --host 127.0.0.1 --port 4196 --strictPort",
		url: "http://127.0.0.1:4196/app/",
	},
});
