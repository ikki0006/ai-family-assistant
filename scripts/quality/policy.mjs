import ts from "typescript";

const network = new Set(["fetch", "WebSocket", "XMLHttpRequest", "EventSource"]);
const restricted = new Set(["skip", "only", "todo", "skipIf", "runIf", "fails"]);

function visit(node, check) {
	check(node);
	ts.forEachChild(node, (child) => visit(child, check));
}

function testName(node) {
	if (!ts.isCallExpression(node)) return;
	const callee = node.expression;
	const each =
		ts.isCallExpression(callee) && /^(it|test|describe)\.each$/.test(callee.expression.getText());
	if (!each && !/^(it|test|describe)$/.test(callee.getText())) return;
	const title = node.arguments[0];
	if (!title) return;
	const rows = each ? callee.arguments[0] : undefined;
	const count = rows && ts.isArrayLiteralExpression(rows) ? rows.elements.length : 1;
	return { title: ts.isStringLiteralLike(title) ? title.text : title.getText(), count };
}

function inventory(tree, testsOnly = false) {
	const cases = new Map();
	visit(tree, (node) => {
		const entry = testName(node);
		if (
			!entry ||
			(testsOnly &&
				(node.expression.getText().startsWith("describe") ||
					!ts.isStringLiteralLike(node.arguments[0]) ||
					!entry.count))
		)
			return;
		const { title, count } = entry;
		const stats = cases.get(title) ?? { count: 0, assertions: 0 };
		stats.count += count;
		visit(node, (part) => {
			if (ts.isCallExpression(part) && part.expression.getText() === "expect") stats.assertions++;
		});
		cases.set(title, stats);
	});
	return cases;
}

// Only for generated changes. A second model reviews what the assertions actually prove.
export function requireRegressionPair(files, original) {
	const tags = new Set(["再現：", "反例："]);
	for (const { path, content } of files) {
		if (!path.startsWith("tests/")) continue;
		const parse = (text) =>
			inventory(ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true), true);
		const before = parse(original(path));
		for (const [name, stats] of parse(content)) {
			if (before.has(name) || !stats.assertions) continue;
			const tag = /^(再現：|反例：)\s*\S/u.exec(name)?.[1];
			if (tag) tags.delete(tag);
		}
	}
	if (tags.size)
		throw Error("Generated changes need new regression and counterexample tests with assertions");
}

function checkModifier(node) {
	if (ts.isCallExpression(node) && testName(node)) {
		for (const arg of node.arguments) {
			if (
				ts.isObjectLiteralExpression(arg) &&
				arg.properties.some((p) => restricted.has(p.name?.text))
			)
				throw new Error("Disabled or exclusive test");
		}
	}
	if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return;
	const name = ts.isPropertyAccessExpression(node) ? node.name : node.argumentExpression;
	if (
		restricted.has(name.text) &&
		/^(it|test|describe|suite|context)\b/.test(node.expression.getText())
	)
		throw new Error("Disabled or exclusive test");
}

function checkTests(tree, original) {
	visit(tree, checkModifier);
	if (!original) return;
	const after = inventory(tree);
	for (const [title, before] of inventory(original)) {
		const next = after.get(title);
		if (!next || next.count < before.count || next.assertions < before.assertions)
			throw new Error("Removed test, parameter case or assertion");
	}
}

export function checkPolicy(path, content, original) {
	if (
		path.startsWith("src/") &&
		!/^src\/infrastructure\/persistence\/d1\/(assets|balances)\.ts$/.test(path) &&
		/private_balance_(accounts|records)|family_asset_(settings|funds|spending|household|review)/i.test(
			content,
		)
	)
		throw new Error("Balance SQL must stay in the dedicated D1 adapters");

	if (
		/(?:\/\/|\/\*|^\s*\*)+\s*(?:biome-ignore|@ts-(?:ignore|nocheck|expect-error)|dependency-cruiser-disable)/im.test(
			content,
		)
	)
		throw new Error("Suppression directive");
	const parse = (source) => ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
	if (path.startsWith("web/src/")) checkWeb(path, parse(content));
	if (path.startsWith("tests/") || path.startsWith("web/e2e/"))
		checkTests(parse(content), original && parse(original));
	if (/^src\/(application|domain|core)\//.test(path)) {
		visit(parse(content), checkNetwork);
	}
}

function checkNetwork(node) {
	if (ts.isElementAccessExpression(node) && network.has(node.argumentExpression?.text))
		throw new Error("Direct network access");
	if (!ts.isIdentifier(node) || !network.has(node.text)) return;
	const parent = node.parent;
	if (ts.isMethodSignature(parent) || ts.isMethodDeclaration(parent)) return;
	if (
		ts.isPropertyAccessExpression(parent) &&
		parent.name === node &&
		!["globalThis", "self", "window"].includes(parent.expression.getText())
	)
		return;
	throw new Error("Direct network access");
}

function checkWeb(path, tree) {
	const adapter = path.startsWith("web/src/infrastructure/");
	if (!/^web\/src\/(domain|application|presentation|infrastructure|bootstrap)\//.test(path))
		throw new Error("Web code must belong to a layer");
	visit(tree, (node) => {
		if (!adapter) checkNetwork(node);
		if (
			ts.isIdentifier(node) &&
			[
				"localStorage",
				"sessionStorage",
				"indexedDB",
				"process",
				"dangerouslySetInnerHTML",
				"innerHTML",
			].includes(node.text)
		)
			throw new Error("Unsafe Web storage or HTML");
		checkWebStyles(node);
		checkWebDependencies(node, path);
	});
}

function checkWebStyles(node) {
	if (ts.isJsxAttribute(node) && node.name.getText() === "style")
		throw new Error("Use theme tokens instead of inline styles");
	if (
		ts.isStringLiteralLike(node) &&
		/#[\da-f]{3,8}\b|\b(?:rgb|hsl|oklch)a?\(|(?:bg|text|border|ring|fill|stroke)-(?:red|green|gray|blue|slate|zinc|orange|teal|emerald|yellow|pink|purple)-\d+/.test(
			node.text,
		)
	)
		throw new Error("Use theme tokens for colors");
}
function checkWebDependencies(node, path) {
	if (ts.isExportDeclaration(node) && node.moduleSpecifier)
		throw new Error("Do not re-export Web dependencies");
	if (ts.isImportDeclaration(node)) checkWebImport(node, path);
	if (
		ts.isCallExpression(node) &&
		(node.expression.kind === ts.SyntaxKind.ImportKeyword ||
			node.expression.getText() === "require")
	)
		throw new Error("Web dependencies must use static imports");
}

function checkWebImport(node, path) {
	const adapter = path.startsWith("web/src/infrastructure/");
	const name = node.moduleSpecifier.text;
	if (name.startsWith("hono") && (!adapter || name !== "hono/client"))
		throw new Error("RPC client belongs in infrastructure");
	if (!name.includes("/src/") && !name.startsWith("src/")) return;
	const clause = node.importClause;
	const elements = clause?.namedBindings?.elements;
	if (!clause?.isTypeOnly || clause.name || elements?.length !== 1 || elements[0].propertyName)
		throw new Error("Only named public types may cross the server boundary");
	const type = elements[0].name.text;
	if (adapter && name === "../../../src/presentation/router/web" && type === "WebApi") return;
	if (
		path === "web/src/domain/api.ts" &&
		name === "../../../src/presentation/router/web-data" &&
		type === "WebData"
	)
		return;
	throw new Error(
		"Only WebApi and WebData may cross the server boundary at their designated imports",
	);
}
