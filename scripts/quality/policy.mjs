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

function inventory(tree) {
	const cases = new Map();
	visit(tree, (node) => {
		const entry = testName(node);
		if (!entry) return;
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
		/(?:\/\/|\/\*|^\s*\*)+\s*(?:biome-ignore|@ts-(?:ignore|nocheck|expect-error)|dependency-cruiser-disable)/im.test(
			content,
		)
	)
		throw new Error("Suppression directive");
	const parse = (source) => ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
	if (path.startsWith("tests/")) checkTests(parse(content), original && parse(original));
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
