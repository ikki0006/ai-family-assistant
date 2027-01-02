const entries = "^(src/index[.]ts|web/src/bootstrap/main[.]tsx)$";

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
	forbidden: [
		{
			name: "reachable-from-app-entry",
			severity: "error",
			from: { path: entries },
			to: { path: "^(src|web/src|shared)/.*[.]tsx?$", pathNot: entries, reachable: false },
		},
		{
			name: "shared-card-is-independent",
			severity: "error",
			from: { path: "^shared/" },
			to: { pathNot: "^shared/card[.]ts$" },
		},

		{
			name: "server-never-imports-web",
			severity: "error",
			from: { path: "^src/" },
			to: { path: "^web/" },
		},
		{
			name: "web-contract-only",
			severity: "error",
			from: { path: "^web/src/" },
			to: { path: "^src/", pathNot: "^src/presentation/router/web(-data)?\\.ts$" },
		},
		{
			name: "web-contract-imports-are-type-only",
			severity: "error",
			from: { path: "^web/src/" },
			to: { path: "^src/", dependencyTypesNot: ["type-only"] },
		},
		{
			name: "web-data-is-types-only",
			severity: "error",
			from: { path: "^src/presentation/router/web-data\\.ts$" },
			to: { dependencyTypesNot: ["type-only"] },
		},
		{
			name: "web-data-only-at-contract",
			severity: "error",
			from: { path: "^web/src/", pathNot: "^web/src/domain/api\\.ts$" },
			to: { path: "^src/presentation/router/web-data\\.ts$" },
		},
		{
			name: "web-domain-is-independent",
			severity: "error",
			from: { path: "^web/src/domain/" },
			to: { pathNot: "^(web/src/domain/|src/presentation/router/web-data\\.ts$)" },
		},
		{
			name: "web-application-is-pure",
			severity: "error",
			from: { path: "^web/src/application/" },
			to: { pathNot: "^(web/src/(application|domain)/|shared/(card|life-plan)[.]ts$)" },
		},
		{
			name: "web-ui-does-not-call-adapters",
			severity: "error",
			from: { path: "^web/src/presentation/" },
			to: { path: "^(src/|web/src/(infrastructure|bootstrap)/|node_modules/.*hono/)" },
		},
		{
			name: "web-adapters-never-import-ui",
			severity: "error",
			from: { path: "^web/src/infrastructure/" },
			to: { path: "^web/src/(presentation|bootstrap)/" },
		},

		{
			name: "production-dependencies-only",
			severity: "error",
			from: { path: "^src/" },
			to: { dependencyTypes: ["npm-dev", "npm-no-pkg"] },
		},
		{
			name: "production-does-not-import-tests",
			severity: "error",
			from: { path: "^src/" },
			to: { path: "^tests/" },
		},
		{
			name: "private-balances-stay-out-of-family-features",
			severity: "error",
			from: {
				pathNot:
					"^src/(application/balances/|infrastructure/(persistence/d1/(balances|assets)\\.ts)|presentation/mcp/assets\\.ts|bootstrap/(mcp|assets)\\.ts)$|^src/application/balances/",
			},
			to: {
				path: "^src/(application/ports/balances\\.ts|application/balances/|infrastructure/(persistence/d1/(balances|assets)\\.ts))",
			},
		},
		{
			name: "asset-ports-stay-private",
			severity: "error",
			from: {
				pathNot:
					"^src/(application/balances/|infrastructure/persistence/d1/assets\\.ts$|presentation/router/(assets|web|web-data)\\.ts$|bootstrap/assets\\.ts$)",
			},
			to: { path: "^src/application/ports/assets\\.ts$" },
		},
		{ name: "no-circular", severity: "error", from: {}, to: { circular: true } },
		{
			name: "no-unresolved",
			severity: "error",
			from: {},
			to: { couldNotResolve: true, pathNot: "^cloudflare:workers$" },
		},
		{
			name: "application-depends-on-domain-and-core",
			severity: "error",
			from: { path: "^src/application/" },
			to: { pathNot: "^(src/(application|core|domain)/|shared/(card|life-plan|briefings)[.]ts$)" },
		},
		{
			name: "tool-contracts-do-not-run-use-cases",
			severity: "error",
			from: { path: "^src/(presentation/tools|application/tools)/" },
			to: { path: "^src/application/(?!ports/|tools/)" },
		},
		{
			name: "workflow-never-imports-line-or-mcp-executors",
			severity: "error",
			from: { path: "^src/application/jobs/" },
			to: {
				path: "^src/application/(agent|balances|improvements|lists|reminders|schedules|tasks)/",
			},
		},
		{
			name: "core-is-independent",
			severity: "error",
			from: { path: "^src/core/" },
			to: { pathNot: "^src/core/" },
		},
		{
			name: "domain-depends-on-core-only",
			severity: "error",
			from: { path: "^src/domain/" },
			to: { pathNot: "^src/(domain|core)/" },
		},
		{
			name: "ports-do-not-depend-on-use-cases",
			severity: "error",
			from: { path: "^src/application/ports/" },
			to: { path: "^src/application/(?!ports/|conversation/conversation\\.ts$)" },
		},
		{
			name: "presentation-does-not-construct-adapters",
			severity: "error",
			from: { path: "^src/presentation/" },
			to: { path: "^src/(infrastructure|bootstrap)/" },
		},
		{
			name: "infrastructure-implements-ports",
			severity: "error",
			from: { path: "^src/infrastructure/" },
			to: {
				path: "^src/(presentation|bootstrap)/|^src/application/(?!ports/|conversation/conversation\\.ts$)",
			},
		},
		{
			name: "entrypoint-is-not-importable",
			severity: "error",
			from: { path: "^src/" },
			to: { path: "^src/index\\.ts$" },
		},
	],
	options: {
		enhancedResolveOptions: {
			exportsFields: ["exports"],
			conditionNames: ["import", "types", "default"],
		},
		doNotFollow: { path: "node_modules" },
		tsPreCompilationDeps: true,
		tsConfig: { fileName: "tsconfig.json" },
	},
};
