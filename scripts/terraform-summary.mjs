import { isDeepStrictEqual } from "node:util";

const labels = new Map([
	["create", ["+", "create"]],
	["update", ["~", "update"]],
	["delete", ["-", "destroy"]],
	["delete,create", ["-/+", "replace"]],
	["create,delete", ["+/-", "replace"]],
	["read", ["<=", "read"]],
	["forget", [".", "forget"]],
	["create,forget", ["+/.", "create then forget"]],
]);

function hasUnknown(value) {
	return (
		value === true || (value && typeof value === "object" && Object.values(value).some(hasUnknown))
	);
}

// Only descend through schema fields. Map keys and collection elements can contain private data.
const nested = new Set([
	"oauth_configuration",
	"dynamic_client_registration",
	"settings",
	"observability",
	"subdomain",
	"spend_limits",
	"read_replication",
]);
function fields(before, after, unknown, prefix = "") {
	const keys = new Set([
		...Object.keys(before ?? {}),
		...Object.keys(after ?? {}),
		...Object.keys(unknown ?? {}),
	]);
	const result = [];
	for (const key of keys) {
		const old = before?.[key];
		const next = after?.[key];
		const pending = unknown?.[key];
		if (isDeepStrictEqual(old, next) && !hasUnknown(pending)) continue;
		const path = prefix + key;
		if (nested.has(key) && old && next && pending !== true) {
			result.push(...fields(old, next, pending, `${path}.`));
		} else {
			result.push(path + fieldNote(old, next, pending));
		}
	}
	return result;
}

function fieldNote(before, after, unknown) {
	if (hasUnknown(unknown)) return " (known after apply)";
	if (before == null) return " (追加)";
	if (after == null) return " (削除)";
	if (Array.isArray(before) && Array.isArray(after)) {
		return ` (${before.length} → ${after.length} 件・内容変更)`;
	}
	return "";
}

function describe({ address, change }) {
	const action = change.actions.join(",");
	const [symbol, label] = labels.get(action) ?? ["?", action];
	// for_each instance keys can be email addresses.
	const resource = address.replace(/\["(?:[^"\\]|\\.)*"\]/g, "[*]");
	const line = `${symbol} ${resource}  # ${label}`;
	if (action !== "update") return line;
	const paths = fields(change.before, change.after, change.after_unknown);
	if (!paths.length) return line;
	if (paths.length === 1 && line.length + paths[0].length < 78) return `${line}  ${paths[0]}`;
	return [line, ...paths.map((path) => `    ${path}`)].join("\n");
}

export function planSummary(plan, operation) {
	const changes = (plan.resource_changes ?? []).filter((r) => !r.change.actions.includes("no-op"));
	const count = (action) =>
		changes.filter((r) => r.mode !== "data" && r.change.actions.includes(action)).length;
	const title = `Plan: ${count("create")} to add, ${count("update")} to change, ${count("delete")} to destroy.`;
	const lines = [`## Terraform ${operation}`, "", `**${title}**`, ""];
	if (changes.length) lines.push("```diff", ...changes.map(describe), "```");
	else lines.push("リソース変更なし");
	const outputs = Object.entries(plan.output_changes ?? {}).filter(
		([, c]) => !c.actions.includes("no-op"),
	);
	if (outputs.length) {
		lines.push("", "Changes to Outputs", "```diff");
		for (const [key, change] of outputs)
			lines.push(`${labels.get(change.actions.join(","))?.[0] ?? "?"} ${key}`);
		lines.push("```");
	}
	return lines.join("\n");
}
