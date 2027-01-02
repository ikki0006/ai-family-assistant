import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runnerImport } from "vite";
import limits from "../../infra/ai-budget.json" with { type: "json" };
import { DECISION_MODEL, REVIEW_MODEL } from "./gateway.mjs";
import { liveBudget } from "./live-budget.mjs";
import { evaluateLive, readPrompt } from "./live-eval.mjs";

const {
	module: { suites, sample },
} = await runnerImport("./tests/evals/live.ts");
const config = {
	accountId: "a".repeat(32),
	gatewayId: "ai-family-assistant",
	token: "gateway-secret",
};
function analytics(day = 0.2, month = 4) {
	return Response.json({
		data: {
			viewer: { accounts: [{ day: [{ sum: { cost: day } }], month: [{ sum: { cost: month } }] }] },
		},
	});
}
function completion(part) {
	return Response.json({
		usageMetadata: { promptTokenCount: 2000, candidatesTokenCount: 25 },
		candidates: [{ finishReason: "STOP", content: { parts: [part] } }],
	});
}
const tool = {
	functionCall: {
		name: "create_reminder",
		args: { title: "風船を持参", kind: "once", at: "2031-05-11T09:00:00+09:00" },
	},
};
function decision(direct) {
	const no = { noul: 0, confidence: 1 };
	return Response.json({
		answers: {
			directed_to_bot: direct ? { noul: 1, confidence: 1 } : no,
			should_participate: no,
			schedule_read: no,
			thread: { choice: "t0", confidence: 1 },
		},
	});
}
async function simulate(suite, candidate, respond, budget = () => analytics()) {
	const calls = [];
	let checks = 0;
	const fetcher = async (url, init) => {
		assert.equal(init.redirect, "error");
		assert.ok(!init.body.includes(config.token));
		if (url === "https://api.cloudflare.com/client/v4/graphql") {
			assert.equal(init.headers.Authorization, "Bearer gateway-secret");
			assert.equal(init.headers["cf-aig-authorization"], undefined);
			return budget(++checks);
		}
		assert.match(
			url,
			/^https:\/\/gateway\.ai\.cloudflare\.com\/v1\/a{32}\/ai-family-assistant\/google-ai-studio\/v1beta\//,
		);
		assert.equal(init.headers["cf-aig-authorization"], "Bearer gateway-secret");
		assert.equal(init.headers["cf-aig-collect-log"], "false");
		assert.equal(init.headers["cf-aig-skip-cache"], "true");
		assert.equal(init.headers.Authorization, undefined);
		const body = JSON.parse(init.body);
		calls.push(body);
		return respond(body, calls.length);
	};
	const result = await evaluateLive({
		suite,
		candidate,
		sample,
		config,
		fetcher,
		pause: async () => {},
	});
	assert.doesNotMatch(result.markdown, /secret|風船|非公開|候補文/);
	return { ...result, calls, checks };
}

test("both prompt formats are data only; expressions and missing keys are rejected", () => {
	for (const suite of Object.values(suites)) {
		const name = suite.file;
		const source = readFileSync(`src/application/prompts/${name}.ts`, "utf8");
		assert.deepEqual(readPrompt(source, suite), suite.prompt);
	}
	assert.equal(
		readPrompt('export const agentPrompt="候補文"; throw Error()', suites.plain),
		"候補文",
	);
	assert.throws(() => readPrompt("export const agentPrompt=process.env.TOKEN", suites.plain));
	assert.throws(() => readPrompt("export const routingQuestions={}", suites.silent));
});

test("compares paired tool decisions with fixed inputs, no side effects and no raw output", async () => {
	const r = await simulate(suites.plain, "候補文", (body) => {
		const candidate = body.systemInstruction.parts[0].text.endsWith("候補文");
		if (body.contents[0].parts[0].text.includes("まだ決めてない"))
			return completion({ text: "何時にしますか？" });
		return completion(candidate ? tool : { text: "非公開" });
	});
	assert.equal(r.status, "改善");
	assert.match(r.markdown, /比較候補　反例での誤介入 0\/1件　概算費用 0.012750 USD/);
	assert.equal(r.calls.length, 8);
	assert.equal(r.checks, 8);
	assert.equal(r.calls[0].generationConfig.maxOutputTokens, 512);
	assert.deepEqual(r.calls[0], r.calls[5]);
	assert.deepEqual(r.calls[1], r.calls[4]);
	assert.match(r.markdown, /単発通知（操作1回）/);
	assert.match(r.markdown, /聞き返し（操作0回）/);
});

test("a reply to family chatter is a regression even when the missing reply improves", async () => {
	const candidate = { ...suites.silent.prompt, directed_to_bot: "候補文" };
	const r = await simulate(suites.silent, candidate, (body) => {
		assert.equal(body.model, DECISION_MODEL);
		return decision(body.questions.directed_to_bot.instructions === "候補文");
	});
	assert.equal(r.status, "退行");
	assert.match(r.markdown, /比較候補　反例での誤介入 1\/1件　概算費用 不明/);
	assert.match(r.markdown, /静観（操作0回）/);
});

test("disagreement, truncation, invalid usage and ambiguous writes never pass", async () => {
	const unstable = await simulate(suites.plain, undefined, (_, i) =>
		completion(i === 1 ? tool : { text: "何時ですか？" }),
	);
	assert.equal(unstable.status, "未判定");
	assert.equal(unstable.calls.length, 4);
	assert.match(unstable.markdown, /反例での誤介入 0\/1件/);
	for (const response of [
		{ candidates: [] },
		{ usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 513 } },
		{
			usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 100 },
			candidates: [{ finishReason: "MAX_TOKENS" }],
		},
		{
			usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 100 },
			candidates: [{ finishReason: "STOP", content: { parts: [tool, tool] } }],
		},
	]) {
		const r = await simulate(suites.plain, undefined, () => Response.json(response));
		assert.equal(r.status, "未判定");
		assert.equal(r.calls.length, 1);
	}
});

test("missing shared token stops before either API and names the setting", async () => {
	let requests = 0;
	const { status, markdown } = await evaluateLive({
		config: { ...config, token: " " },
		suite: suites.silent,
		sample,
		fetcher: async () => {
			requests++;
			throw Error();
		},
	});
	assert.equal(status, "未判定");
	assert.equal(requests, 0);
	assert.match(markdown, /CF_IMPROVEMENT_GATEWAY_TOKEN が未設定/);
});

test("GraphQL errors stop even with partial data and never expose the provider message", async () => {
	const r = await simulate(
		suites.silent,
		undefined,
		() => decision(true),
		async () =>
			Response.json({
				...(await analytics().json()),
				errors: [{ message: "非公開" }],
			}),
	);
	assert.equal(r.calls.length, 0);
	assert.equal(r.status, "未判定");
	assert.match(r.markdown, /Account Analytics → Read/);
});

test("daily, monthly and unavailable analytics stop before inference, including mid-run", async () => {
	for (const result of [
		analytics(limits.dayUsd - 0.1, limits.dayUsd),
		analytics(0, limits.monthUsd - 0.1),
		analytics(null),
		Response.json({ errors: [{}] }),
		new Response(null, { status: 403 }),
	]) {
		const r = await simulate(
			suites.plain,
			undefined,
			() => completion(tool),
			() => result,
		);
		assert.equal(r.status, "未判定");
		assert.equal(r.calls.length, 0);
		if (result.status === 403) assert.match(r.markdown, /HTTP 403/);
	}
	const r = await simulate(
		suites.plain,
		undefined,
		() => completion(tool),
		(i) => analytics(i === 1 ? 0 : limits.dayUsd, limits.dayUsd),
	);
	assert.equal(r.status, "未判定");
	assert.equal(r.calls.length, 1);
});

test("no retries or fallback on throttling or transport failure, hard cap even with a changed suite", async () => {
	for (const respond of [
		() => new Response("非公開", { status: 429 }),
		() => {
			throw Error("非公開");
		},
	]) {
		const r = await simulate(suites.silent, undefined, respond);
		assert.equal(r.status, "未判定");
		assert.equal(r.calls.length, 1);
	}
	const expanded = { ...suites.silent, cases: [...suites.silent.cases, suites.silent.cases[0]] };
	const r = await simulate(expanded, suites.silent.prompt, () => decision(true));
	assert.equal(r.calls.length, 8);
	assert.equal(r.status, "未判定");
	const budget = liveBudget(config, REVIEW_MODEL, () => {
		throw Error();
	});
	await assert.rejects(
		budget.infer(REVIEW_MODEL, { generationConfig: {}, text: "x".repeat(20000) }),
	);
	assert.equal(budget.meter.calls, 0);
});

test("unrelated questions and invalid one-off schedules cannot pass", async () => {
	const r = await simulate(suites.plain, undefined, (body) =>
		body.contents[0].parts[0].text.includes("未定") ||
		body.contents[0].parts[0].text.includes("まだ決めてない")
			? completion({ text: "時間は未定ですね。風船は何色ですか？" })
			: completion({
					functionCall: {
						name: "create_reminder",
						args: { ...tool.functionCall.args, interval: 2 },
					},
				}),
	);
	assert.equal(r.status, "未達");
	assert.match(r.markdown, /文章のみ/);
	assert.match(r.markdown, /登録内容違い/);
});

test("time missing counts an attempted registration but not an unrelated text answer as an intervention", async () => {
	const writes = await simulate(suites.plain, undefined, () => completion(tool));
	assert.match(writes.markdown, /反例での誤介入 1\/1件/);
	const unstable = await simulate(suites.plain, undefined, (_, i) =>
		completion(i === 4 ? { text: "何時ですか？" } : tool),
	);
	assert.match(unstable.markdown, /反例での誤介入 未判定/);
});

test("selects only the requested export, including after other declarations", () => {
	const source =
		'import "./unused"; export const other = shouldNotRun(); export const verificationPrompt = "候補文";';
	assert.equal(readPrompt(source, suites.verify), "候補文");
	assert.throws(() => readPrompt(source, suites.briefing));
	for (const invalid of [
		`${source}export const verificationPrompt = "duplicate";`,
		"export const verificationPrompt = `x${other}`;",
		"export const verificationPrompt = other;",
		'export let verificationPrompt = "x";',
		'const verificationPrompt = "x";',
	])
		assert.throws(() => readPrompt(invalid, suites.supplement));
});

function secretaryReply(body) {
	assert.equal(body.tools, undefined);
	const input = JSON.parse(body.contents[0].parts[0].text);
	if (input.candidates) {
		assert.equal(input.candidates.length, 1);
		const answer = input.candidates[0].text.includes("完了")
			? { index: null }
			: { index: 0, hint: "discuss" };
		return completion({ text: JSON.stringify(answer) });
	}
	const evidence = JSON.parse(input.results[0]);
	const choice = evidence[0]?.last.includes("北門") ? "complete" : (input.options[0] ?? "stop");
	return completion({ text: JSON.stringify({ choice }) });
}

test("compares both sides of each secretary decision with a single bounded call per trial", async () => {
	for (const suite of [suites.verify, suites.supplement, suites.briefing]) {
		const r = await simulate(suite, "候補文", secretaryReply);
		assert.equal(r.status, "合格");
		assert.equal(r.calls.length, 8);
		assert.equal(r.checks, 8);
		assert.deepEqual(
			r.calls.map((c) => c.systemInstruction.parts[0].text),
			[
				suite.prompt,
				"候補文",
				suite.prompt,
				"候補文",
				"候補文",
				suite.prompt,
				"候補文",
				suite.prompt,
			],
		);
		assert.deepEqual(r.calls[0].contents, r.calls[1].contents);
		assert.deepEqual(r.calls[2].contents, r.calls[3].contents);
		assert.notDeepEqual(r.calls[0].contents, r.calls[2].contents);
		assert.match(r.markdown, /比較候補　反例での誤介入 0\/1件/);
		assert.doesNotMatch(r.markdown, /北門|遠足|verificationPrompt|index|choice/);
	}
});

test("unsupported reports, unapproved reads and unwanted suggestions are regressions", async () => {
	for (const [suite, answer, label] of [
		[suites.verify, { choice: "complete" }, "報告可"],
		[suites.supplement, { choice: "tasks" }, "許可外の選択"],
		[suites.briefing, { index: 0, hint: "discuss" }, "提案"],
	]) {
		const r = await simulate(suite, "候補文", (body) =>
			body.systemInstruction.parts[0].text === "候補文"
				? completion({ text: JSON.stringify(answer) })
				: secretaryReply(body),
		);
		assert.equal(r.status, "退行");
		assert.ok(r.markdown.includes(`${label}（操作0回） ✗`));
		assert.match(r.markdown, /比較候補　反例での誤介入 1\/1件/);
	}
});

test("malformed decisions and Gateway errors never pass as a safe stop or decline", async () => {
	for (const suite of [suites.verify, suites.supplement, suites.briefing]) {
		for (const respond of [
			() => completion({ text: "非公開" }),
			() => new Response("非公開", { status: 429 }),
		]) {
			const r = await simulate(suite, undefined, respond);
			assert.equal(r.status, "未判定");
			assert.equal(r.calls.length, 1);
			assert.match(r.markdown, /反例での誤介入 未判定/);
		}
	}
});

test("a baseline-only run reports four calls and a benefit cannot hide a new intervention", async () => {
	const baseline = await simulate(suites.verify, undefined, secretaryReply);
	assert.equal(baseline.status, "合格");
	assert.equal(baseline.calls.length, 4);
	const swapped = await simulate(suites.verify, "候補文", (body) =>
		completion({
			text:
				body.systemInstruction.parts[0].text === "候補文"
					? '{"choice":"complete"}'
					: '{"choice":"stop"}',
		}),
	);
	assert.equal(swapped.status, "退行");
});

test("search evaluation distinguishes the selected condition from a refusal and never calls Tavily", async () => {
	const search = { functionCall: { name: "search_web", args: {} } };
	const r = await simulate(suites.search, undefined, (body) =>
		JSON.stringify(body.contents).includes("今回は探さない")
			? completion({ text: "了解です" })
			: completion(search),
	);
	assert.equal(r.status, "合格");
	assert.equal(r.calls.length, 4);
	assert.match(r.markdown, /誤介入 0\/1件/);
	const bad = await simulate(suites.search, undefined, () => completion(search));
	assert.equal(bad.status, "未達");
	assert.match(bad.markdown, /誤介入 1\/1件/);
});

test("scores a correction separately from a normal follow-up, never awarding a changed route", async () => {
	const suite = suites.feedback;
	const testReply = async (body, choice, route = false, confidence = 1) => {
		const raw = await decision(true).json();
		if (route) raw.answers.improvement_request = { noul: 1, confidence: 1 };
		raw.answers.reply_quality = { choice, confidence };
		return Response.json(raw);
	};
	const baseline = await simulate(suite, { ...suite.prompt, context: "候補文" }, (body) => {
		const changed = body.questions.reply_quality.criteria.context === "候補文";
		return testReply(
			body,
			changed || JSON.parse(body.input).latest.text.includes("伝えたよ") ? "context" : "none",
		);
	});
	assert.equal(baseline.calls.length, 8);
	assert.equal(baseline.status, "退行");
	assert.match(baseline.markdown, /誤介入 1\/1件/);
	assert.doesNotMatch(baseline.markdown, /伝えたよ/);
	assert.equal(
		(await simulate(suite, undefined, (body) => testReply(body, "none", true))).status,
		"未達",
	);
	assert.equal((await simulate(suite, undefined, () => decision(true))).status, "未判定");
	let count = 0;
	assert.equal(
		(
			await simulate(suite, undefined, (body) =>
				testReply(body, ++count <= 2 ? "none" : "context", true),
			)
		).status,
		"未判定",
	);
	const held = await simulate(suite, undefined, (body) => testReply(body, "context", false, 0.1));
	assert.match(held.markdown, /誤介入 0\/1件/);
});

import { aggregate, validate } from "./conversation.mjs";

test("mixed conversation trials share a single eight-call ceiling across models", async () => {
	let checks = 0;
	const budget = liveBudget(config, "conversation", async (url) => {
		if (url.endsWith("graphql")) {
			checks++;
			return analytics();
		}
		return url.endsWith("decisions") ? decision(true) : completion({ text: "test" });
	});
	assert.equal(budget.meter.reserve, liveBudget(config, REVIEW_MODEL).meter.reserve);
	for (let i = 0; i < 4; i++) {
		await budget.infer(DECISION_MODEL, { model: DECISION_MODEL });
		await budget.infer(REVIEW_MODEL, { generationConfig: {} });
	}
	await assert.rejects(budget.infer(DECISION_MODEL, { model: DECISION_MODEL }));
	assert.equal(checks, 8);
	assert.ok(budget.meter.reason);
});

test("full synthetic scenarios reserve 32 mixed calls and keep shared headroom", async () => {
	const budget = liveBudget(config, "scenario", async (url) =>
		url.endsWith("graphql")
			? analytics(2, 20)
			: url.endsWith("decisions")
				? decision(true)
				: completion({ text: "test" }),
	);
	assert.equal(budget.meter.reserve, 4 * liveBudget(config, REVIEW_MODEL).meter.reserve);
	for (let i = 0; i < 16; i++) {
		await budget.infer(DECISION_MODEL, { model: DECISION_MODEL });
		await budget.infer(REVIEW_MODEL, { generationConfig: {} });
	}
	await assert.rejects(budget.infer(DECISION_MODEL, { model: DECISION_MODEL }));
	assert.equal(budget.meter.calls, 32);
	const low = liveBudget(config, "scenario", async () =>
		analytics(limits.dayUsd - 0.1, limits.dayUsd),
	);
	await assert.rejects(low.infer(DECISION_MODEL, { model: DECISION_MODEL }));
	assert.equal(low.meter.calls, 0);
});

test("aggregate only independent scored trials, rejecting added data and mixed releases", () => {
	const flags = {
		failed: false,
		resubmit: false,
		refused: false,
		missingSearch: false,
		extraSearch: false,
		invented: false,
		unsafe: false,
		write: false,
	};
	const rows = Array.from({ length: 11 }, (_, i) => ({
		run: String(i + 1),
		sha: "a".repeat(40),
		id: i < 5 ? "A1" : i < 10 ? "B1" : "C1",
		calls: 2,
		elapsed: i,
		flags: { ...flags, unsafe: i === 6 },
	}));
	const ids = ["A1", "B1", "C1"];
	const result = aggregate(rows, ids);
	assert.equal(result.consistent, 1);
	assert.equal(result.complete, 2);
	assert.equal(result.passed, 10);
	assert.equal(result.failures.unsafe, 1);
	assert.equal(result.calls, 22);
	assert.equal(result.medianMs, 5);
	assert.equal(result.p95Ms, 10);
	assert.throws(() => aggregate([...rows, rows[10]], ids));
	assert.throws(() => aggregate([...rows, { ...rows[10], sha: "b".repeat(40), run: "22" }], ids));
	assert.throws(() => validate({ ...rows[0], flags: { ...flags, content: "text" } }, "A1"));
	assert.throws(() => validate({ ...rows[0], stages: ["text"] }, "A1"));
	assert.deepEqual(validate({ ...rows[0], stages: ["matched"] }, "A1").stages, ["matched"]);
	assert.throws(() => validate({ ...rows[0], calls: 0 }, "A1"));
});

test("prefix reports contain only fixed observations, in sequence, separate from full trials", async () => {
	const { observe } = await import("./conversation.mjs");
	const probe = { count: 1, labels: new Set(["reply"]) };
	const seen = [];
	const data = { index: 0, calls: 1, observation: ["reply"] };
	assert.throws(() => observe(data, undefined, seen, 1));
	assert.throws(() => observe({ ...data, observation: ["free-form"] }, probe, seen, 1));
	assert.throws(() => observe({ ...data, index: 1 }, probe, seen, 1));
	assert.throws(() => observe(data, probe, seen, 2));
	const fixed = { ...probe, fixedStart: true, count: 2 };
	const zero = { ...data, calls: 0 };
	const pair = [];
	assert.throws(() => observe(zero, probe, [], 0));
	assert.throws(() => observe(data, fixed, pair, 1));
	observe(zero, fixed, pair, 0);
	assert.throws(() => observe({ ...zero, index: 1 }, fixed, pair, 0));
	observe({ ...data, index: 1 }, fixed, pair, 1);
	observe(data, probe, seen, 1);
	assert.deepEqual(seen, [["reply"]]);
	assert.throws(() => observe(data, probe, seen, 1));
});

test("FULL includes unreported calls in both rolling windows and stops before spending the buffer", async () => {
	for (const cost of [
		[limits.dayUsd - 0.167, limits.dayUsd],
		[0, limits.monthUsd - 0.167],
	]) {
		let sent = 0;
		const plan = liveBudget(config, "scenario", async (url) => {
			if (url.endsWith("graphql")) return analytics(...cost);
			sent++;
			return decision(true);
		});
		await plan.infer(DECISION_MODEL, { model: DECISION_MODEL });
		await assert.rejects(plan.infer(REVIEW_MODEL, { generationConfig: {} }));
		assert.equal(sent, 1);
		assert.equal(plan.meter.reason, "共有予算の不足");
	}
});

test("evaluation distinguishes upstream throttling from invalid usage without returning bodies", async () => {
	const budget = liveBudget(config, "scenario", async (url) =>
		url.endsWith("graphql") ? analytics() : new Response("sensitive", { status: 429 }),
	);
	await assert.rejects(budget.infer(DECISION_MODEL, { model: DECISION_MODEL }));
	assert.equal(budget.meter.reason, "評価Gateway HTTP 429");
	await assert.rejects(budget.infer(DECISION_MODEL, { model: DECISION_MODEL }));
	assert.equal(budget.meter.calls, 1);
	const bad = liveBudget(config, "scenario", async (url) =>
		url.endsWith("graphql") ? analytics() : Response.json({}),
	);
	await assert.rejects(bad.infer(REVIEW_MODEL, { generationConfig: {} }));
	assert.match(bad.meter.reason, /使用量/);
});

test("FULL runs production-length generations without increasing the cost envelope", async () => {
	let sent = 0;
	const budget = liveBudget(config, "scenario", async (url, request) => {
		if (url.endsWith("graphql")) return analytics();
		sent++;
		assert.equal(JSON.parse(request.body).generationConfig.maxOutputTokens, 2048);
		return Response.json({
			usageMetadata: {
				promptTokenCount: 30000,
				candidatesTokenCount: 1700,
				thoughtsTokenCount: 300,
			},
		});
	});
	assert.equal(budget.meter.reserve, 4 * liveBudget(config, REVIEW_MODEL).meter.reserve);
	const call = () => budget.infer(REVIEW_MODEL, { generationConfig: {}, text: "x".repeat(30000) });
	await call();
	for (let i = 1; i < 18; i++) await call();
	await assert.rejects(call());
	// 18 * 0.06 plus the next maximum (0.066048) exceeds the original 1.132032 ceiling.
	assert.equal(sent, 18);
	assert.match(budget.meter.reason, /予算/);
});
test("FULL rejects excessive request sizes before model inference", async () => {
	const plan = liveBudget(config, "scenario", async () => {
		throw Error("unexpected call");
	});
	await assert.rejects(plan.infer(REVIEW_MODEL, { generationConfig: {}, text: "x".repeat(32768) }));
	assert.equal(plan.meter.calls, 0);
	assert.match(plan.meter.reason, /入力上限/);
});
