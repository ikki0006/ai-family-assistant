import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createRootRoute, createRoute, createRouter } from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { assetApi, briefingApi, calendarApi, loadPage } from "../infrastructure/api";
import { Assets } from "../presentation/assets";
import { SettingsDialog } from "../presentation/calendar";
import { Portal, isAssetView, parseSection } from "../presentation/portal";
import "../presentation/theme.css";

const root = createRootRoute();
const home = createRoute({
	getParentRoute: () => root,
	path: "/",
	validateSearch: (search) => ({
		settings:
			search.settings === "family" || search.view === "calendar" ? ("family" as const) : undefined,
		view: parseSection(search.view),
	}),
	component: Home,
});
function Home() {
	const { view, settings } = home.useSearch();
	return (
		<>
			{isAssetView(view) ? (
				<Assets view={view} api={assetApi} briefings={briefingApi} />
			) : (
				<Portal load={loadPage} section={view} />
			)}
			{settings && <SettingsDialog api={calendarApi} briefings={briefingApi} />}
		</>
	);
}
const router = createRouter({ routeTree: root.addChildren([home]), basepath: "/app" });
const client = new QueryClient();
const container = document.getElementById("root");
if (!container) throw new Error("Missing root");
createRoot(container).render(
	<QueryClientProvider client={client}>
		<RouterProvider router={router} />
	</QueryClientProvider>,
);
