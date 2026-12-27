import { Hono } from "hono";
import type { WebContext } from "./calendar";
export interface AssetPanel {
	load(owner: string): Promise<{
		accounts: { id: string; name: string; history: { seq: number; yen: number; at: string }[] }[];
	}>;
}
export function assetRouter(panel?: AssetPanel) {
	return new Hono<WebContext>().get("/api/assets", async (c) => {
		const owner = c.get("owner");
		if (!panel || !owner?.trim()) return c.json({ error: "forbidden" }, 403);
		return c.json(await panel.load(owner), 200);
	});
}
