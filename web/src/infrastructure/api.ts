import { hc } from "hono/client";
import type { WebApi } from "../../../src/presentation/router/web";
import { type LoadPage, SignInRequired } from "../application/list";

const client = hc<WebApi>("/app");
export const loadPage: LoadPage = async (section) => {
	const key = section === "jobs" && /^#doc-([0-9a-f-]{36})$/.exec(location.hash)?.[1];
	const response = await client.api[section].$get(
		{},
		{
			init: {
				headers: key ? { "X-Family-Document": key } : {},
				cache: "no-store",
				redirect: "manual",
			},
		},
	);
	if ([401, 403].includes(response.status) || response.type === "opaqueredirect")
		throw new SignInRequired();
	if (!response.ok) throw new Error("unavailable");
	return response.json();
};
