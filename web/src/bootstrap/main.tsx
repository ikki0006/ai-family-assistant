import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createRootRoute, createRoute, createRouter } from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { briefingApi, calendarApi, loadPage } from "../infrastructure/api";
import { SettingsDialog } from "../presentation/calendar";
import { Portal, parseSection } from "../presentation/portal";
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
			<Portal load={loadPage} section={view} />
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
