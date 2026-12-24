import tailwind from "@tailwindcss/vite";
import { defineConfig } from "vite";
export default defineConfig({
	base: "/app/",
	plugins: [tailwind()],
	build: { outDir: "static/app", emptyOutDir: true },
});
