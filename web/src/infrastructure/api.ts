import { hc } from "hono/client";
import type { WebApi } from "../../../src/presentation/router/web";
import { type LoadPage, SignInRequired } from "../application/list";

const client = hc<WebApi>("/app");
export const loadPage: LoadPage = async (section) => {
	const response = await client.api[section].$get(
		{},
		{ init: { cache: "no-store", redirect: "manual" } },
	);
	if ([401, 403].includes(response.status) || response.type === "opaqueredirect")
		throw new SignInRequired();
	if (!response.ok) throw new Error("unavailable");
	return response.json();
};
