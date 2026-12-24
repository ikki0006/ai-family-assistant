import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createRootRoute, createRoute, createRouter } from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { loadReminders } from "../infrastructure/api";
import { Reminders } from "../presentation/reminders";
import "../presentation/theme.css";

const root = createRootRoute();
const home = createRoute({
	getParentRoute: () => root,
	path: "/",
	component: () => <Reminders load={loadReminders} />,
});
const router = createRouter({ routeTree: root.addChildren([home]), basepath: "/app" });
const client = new QueryClient();
const container = document.getElementById("root");
if (!container) throw new Error("Missing root");
createRoot(container).render(
	<QueryClientProvider client={client}>
		<RouterProvider router={router} />
	</QueryClientProvider>,
);
